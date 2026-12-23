import type {
  AuditorService,
  AuthService,
  LoggerService,
} from '@backstage/backend-plugin-api';
import {
  type Entity,
  parseEntityRef,
  RELATION_OWNED_BY,
  stringifyEntityRef,
} from '@backstage/catalog-model';
import {
  ConflictError,
  InputError,
  NotAllowedError,
  NotFoundError,
} from '@backstage/errors';
import type { CatalogService } from '@backstage/plugin-catalog-node';
import type { NotificationService } from '@backstage/plugin-notifications-node';
import type {
  ApprovalProgress,
  ApprovalRequest,
  ApprovalRequestDetails,
  ApprovalRequirement,
  ApprovalRequirementInput,
  ApprovalStatus,
  CreateApprovalRequest,
} from '@internal/backstage-plugin-scaffolder-approvals-common';
import type { ApprovalStore, StoredRequest } from './ApprovalStore';

/** The task asks every few seconds. After this, it is seen as gone. */
export const ABANDONED_AFTER_MS = 60_000;

/** The signed-in user, and everything they are a member of. */
export type Viewer = { userRef: string; refs: string[] };

type Request = NonNullable<
  Parameters<AuditorService['createEvent']>[0]['request']
>;

type Options = {
  auditor: AuditorService;
  auth: AuthService;
  catalog: CatalogService;
  logger: LoggerService;
  notifications: NotificationService;
  store: ApprovalStore;
};

function getStatus(request: StoredRequest): ApprovalStatus {
  if (request.status !== 'pending') return request.status;
  const now = Date.now();
  if (now >= Date.parse(request.expiresAt)) return 'expired';
  return now - Date.parse(request.lastSeenAt) > ABANDONED_AFTER_MS
    ? 'abandoned'
    : 'pending';
}

function getProgress(request: StoredRequest): ApprovalProgress {
  return {
    status: getStatus(request),
    requirements: request.requirements.map((requirement, index) => ({
      ...requirement,
      approvedBy: request.decisions
        .filter(
          ({ decision, requirements }) =>
            decision === 'approve' && requirements.includes(index),
        )
        .map(({ user }) => user),
    })),
    decisions: request.decisions.map(
      ({ requirements: _, ...decision }) => decision,
    ),
  };
}

/** Indexes of the requirements that the user can approve for. */
function getMatches(request: StoredRequest, viewer: Viewer): number[] {
  return request.requirements.flatMap((requirement, index) =>
    requirement.approvers.some(ref => viewer.refs.includes(ref)) ? [index] : [],
  );
}

/** Explains why the user cannot decide, or returns undefined. */
function getObstacle(
  request: StoredRequest,
  viewer: Viewer,
): Error | undefined {
  const status = getStatus(request);
  if (status !== 'pending') {
    return new ConflictError(`This request is already ${status}`);
  }
  if (!getMatches(request, viewer).length) {
    return new NotAllowedError('You are not one of the approvers');
  }
  if (request.requestedBy === viewer.userRef && !request.allowSelfApproval) {
    return new NotAllowedError('You cannot decide about your own request');
  }
  if (request.decisions.some(({ user }) => user === viewer.userRef)) {
    return new ConflictError('You have already approved this request');
  }
  return undefined;
}

function toResponse(request: StoredRequest, viewer: Viewer): ApprovalRequest {
  return {
    id: request.id,
    taskId: request.taskId,
    title: request.title,
    templateRef: request.templateRef,
    requestedBy: request.requestedBy,
    createdAt: request.createdAt,
    expiresAt: request.expiresAt,
    ...getProgress(request),
    canDecide: !getObstacle(request, viewer),
  };
}

const canSee = (request: StoredRequest, viewer: Viewer) =>
  request.requestedBy === viewer.userRef ||
  getMatches(request, viewer).length > 0;

/** The single place that decides who may see and approve a request. */
export class ApprovalService {
  constructor(private readonly options: Options) {}

  async create(input: CreateApprovalRequest): Promise<string> {
    const { store, auditor } = this.options;
    const { approvals, diffs, ...rest } = input;
    const now = new Date().toISOString();
    const event = await auditor.createEvent({
      eventId: 'approval-request',
      severityLevel: 'medium',
      meta: {
        taskId: input.taskId,
        user: input.requestedBy,
        title: input.title,
      },
    });
    try {
      if (input.expiresAt <= now) throw new InputError('expiresAt is over');
      const requirements = await this.resolve(approvals);
      const id = await store.create(
        { ...rest, requirements, createdAt: now, lastSeenAt: now },
        diffs,
      );
      await event.success({ meta: { id, requirements } });
      const approvers = new Set(requirements.flatMap(r => r.approvers));
      await this.notify(id, [...approvers], 'Waiting for your approval', {
        description: input.title,
        exclude: input.allowSelfApproval ? undefined : input.requestedBy,
      });
      return id;
    } catch (error) {
      await event.fail({ error: error as Error });
      throw error;
    }
  }

  /** Tells the task how far it is, and records that the task still waits. */
  async poll(id: string): Promise<ApprovalProgress> {
    return this.options.store.update(id, async (request, changes) => {
      if (!request) throw new NotFoundError(`No approval request '${id}'`);
      if (request.status !== 'pending') return getProgress(request);
      const lastSeenAt = new Date().toISOString();
      await changes.setSeen(lastSeenAt);
      const progress = getProgress({ ...request, lastSeenAt });
      if (progress.status === 'expired') await changes.setStatus('expired');
      return progress;
    });
  }

  async cancel(id: string): Promise<void> {
    await this.options.store.update(id, async (request, changes) => {
      if (request?.status === 'pending') await changes.setStatus('cancelled');
    });
  }

  async list(
    viewer: Viewer,
    options: { view: 'waiting' | 'mine' | 'all'; taskId?: string },
  ): Promise<ApprovalRequest[]> {
    const requests = await this.options.store.list({
      ...viewer,
      taskId: options.taskId,
      onlyPending: options.view === 'waiting',
      onlyOwn: options.view === 'mine',
    });
    return requests
      .map(request => toResponse(request, viewer))
      .filter(({ canDecide }) => options.view !== 'waiting' || canDecide);
  }

  async get(id: string, viewer: Viewer): Promise<ApprovalRequestDetails> {
    const request = await this.find(id);
    // Does not tell whether the request exists.
    if (!request || !canSee(request, viewer)) {
      throw new NotFoundError(`No approval request '${id}'`);
    }
    return {
      ...toResponse(request, viewer),
      diffs: await this.options.store.getDiffs(id),
    };
  }

  async decide(
    id: string,
    viewer: Viewer,
    input: { decision: 'approve' | 'reject'; comment?: string },
    httpRequest?: Request,
  ): Promise<ApprovalRequest> {
    const before = await this.find(id);
    if (!before || !canSee(before, viewer)) {
      throw new NotFoundError(`No approval request '${id}'`);
    }
    const event = await this.options.auditor.createEvent({
      eventId: 'approval-decision',
      severityLevel: 'medium',
      request: httpRequest,
      meta: {
        id,
        taskId: before.taskId,
        user: viewer.userRef,
        decision: input.decision,
      },
    });
    let after: StoredRequest;
    try {
      after = await this.options.store.update(id, async (request, changes) => {
        if (!request) throw new NotFoundError(`No approval request '${id}'`);
        const obstacle = getObstacle(request, viewer);
        if (obstacle) throw obstacle;
        const decision = {
          user: viewer.userRef,
          decision: input.decision,
          comment: input.comment || undefined,
          requirements: getMatches(request, viewer),
          createdAt: new Date().toISOString(),
        };
        await changes.addDecision(decision);
        const updated = {
          ...request,
          decisions: [...request.decisions, decision],
        };
        if (input.decision === 'reject') {
          updated.status = 'rejected';
        } else if (
          getProgress(updated).requirements.every(
            ({ approvedBy, minApprovals }) => approvedBy.length >= minApprovals,
          )
        ) {
          updated.status = 'approved';
        }
        if (updated.status !== 'pending') {
          await changes.setStatus(updated.status);
        }
        return updated;
      });
      await event.success({ meta: { status: after.status } });
    } catch (error) {
      await event.fail({ error: error as Error });
      throw error;
    }
    if (after.status !== 'pending') {
      await this.notify(
        id,
        [after.requestedBy],
        after.status === 'approved' ? 'Request approved' : 'Request rejected',
        { description: after.title, exclude: viewer.userRef },
      );
    }
    return toResponse(after, viewer);
  }

  private async find(id: string) {
    // Postgres refuses to compare a UUID with other text.
    return /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
      ? this.options.store.get(id)
      : undefined;
  }

  /** Finds the approvers. Fails if someone who must approve does not exist. */
  private async resolve(
    approvals: ApprovalRequirementInput[],
  ): Promise<ApprovalRequirement[]> {
    const result: ApprovalRequirement[] = [];
    for (const { name, groups, ownerOf, minApprovals = 1 } of approvals) {
      if (Boolean(groups?.length) === Boolean(ownerOf?.length)) {
        throw new InputError(
          `The approval '${name}' needs either 'groups' or 'ownerOf'`,
        );
      }
      if (groups) {
        const refs = groups.map(ref => normalize(ref, 'Group'));
        await this.getEntities(refs);
        result.push({ name, approvers: [...new Set(refs)], minApprovals });
        continue;
      }

      const refs = [...new Set(ownerOf!.map(ref => normalize(ref)))];
      const owned = new Map<string, { titles: string[]; owners: string[] }>();
      for (const entity of await this.getEntities(refs)) {
        const owners = (entity.relations ?? [])
          .filter(({ type }) => type === RELATION_OWNED_BY)
          .map(({ targetRef }) => normalize(targetRef))
          .sort();
        if (!owners.length) {
          throw new InputError(
            `${stringifyEntityRef(entity)} has no owner who could approve`,
          );
        }
        const key = JSON.stringify(owners);
        const title = entity.metadata.title ?? entity.metadata.name;
        const entry = owned.get(key) ?? { titles: [], owners };
        entry.titles.push(title);
        owned.set(key, entry);
      }
      await this.getEntities([...owned.values()].flatMap(o => o.owners));
      for (const { titles, owners } of owned.values()) {
        result.push({
          name: `${name} (${titles.join(', ')})`,
          approvers: owners,
          minApprovals,
        });
      }
    }
    return result;
  }

  private async getEntities(refs: string[]): Promise<Entity[]> {
    const { auth, catalog } = this.options;
    const { items } = await catalog.getEntitiesByRefs(
      { entityRefs: refs },
      { credentials: await auth.getOwnServiceCredentials() },
    );
    return items.map((entity, i) => {
      if (!entity) {
        throw new InputError(`${refs[i]} is not in the catalog`);
      }
      return entity;
    });
  }

  private async notify(
    id: string,
    recipients: string[],
    title: string,
    options: { description: string; exclude?: string },
  ) {
    try {
      await this.options.notifications.send({
        recipients: {
          type: 'entity',
          entityRef: recipients,
          excludeEntityRef: options.exclude,
        },
        payload: {
          title,
          description: options.description,
          link: `/approvals/${id}`,
          topic: 'scaffolder-approvals',
        },
      });
    } catch (error) {
      // The request can still be found on the Approvals page.
      this.options.logger.warn(
        `Could not send a notification for the approval request ${id}`,
        error as Error,
      );
    }
  }
}

function normalize(ref: string, defaultKind?: string): string {
  try {
    return stringifyEntityRef(
      parseEntityRef(ref, { defaultKind, defaultNamespace: 'default' }),
    );
  } catch {
    throw new InputError(`'${ref}' is not a valid entity ref`);
  }
}
