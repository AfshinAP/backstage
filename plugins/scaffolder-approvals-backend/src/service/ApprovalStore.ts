import { randomUUID } from 'node:crypto';
import type {
  ApprovalDecision,
  ApprovalRequirement,
  ApprovalStatus,
  ChangeDiff,
} from '@internal/backstage-plugin-scaffolder-approvals-common';
import type { Knex } from 'knex';

/** The most requests that are listed at once, newest first. */
const MAX_ITEMS = 200;

export type StoredDecision = ApprovalDecision & {
  /** Indexes of the requirements that this decision counts for. */
  requirements: number[];
};

export type StoredRequest = {
  id: string;
  taskId: string;
  title: string;
  templateRef?: string;
  requestedBy: string;
  status: ApprovalStatus;
  allowSelfApproval: boolean;
  requirements: ApprovalRequirement[];
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
  decisions: StoredDecision[];
};

type Row = {
  id: string;
  task_id: string;
  title: string;
  template_ref: string | null;
  requested_by: string;
  status: ApprovalStatus;
  allow_self_approval: boolean | number;
  requirements: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
};

type DecisionRow = {
  request_id: string;
  user_ref: string;
  decision: 'approve' | 'reject';
  comment: string | null;
  requirements: string;
  created_at: string;
};

/** Everything but the diffs, which can be large. */
const COLUMNS = [
  'id',
  'task_id',
  'title',
  'template_ref',
  'requested_by',
  'status',
  'allow_self_approval',
  'requirements',
  'created_at',
  'expires_at',
  'last_seen_at',
];

const REQUESTS = 'approval_requests';
const APPROVERS = 'approval_approvers';
const DECISIONS = 'approval_decisions';

export class ApprovalStore {
  constructor(private readonly db: Knex) {}

  async create(
    request: Omit<StoredRequest, 'id' | 'decisions' | 'status'>,
    diffs: ChangeDiff[],
  ): Promise<string> {
    const id = randomUUID();
    const approvers = new Set(request.requirements.flatMap(r => r.approvers));
    await this.db.transaction(async tx => {
      await tx(REQUESTS).insert({
        id,
        task_id: request.taskId,
        title: request.title,
        template_ref: request.templateRef ?? null,
        requested_by: request.requestedBy,
        status: 'pending',
        allow_self_approval: request.allowSelfApproval,
        requirements: JSON.stringify(request.requirements),
        diffs: JSON.stringify(diffs),
        created_at: request.createdAt,
        expires_at: request.expiresAt,
        last_seen_at: request.lastSeenAt,
      });
      await tx(APPROVERS).insert(
        [...approvers].map(ref => ({ request_id: id, entity_ref: ref })),
      );
    });
    return id;
  }

  /** Lists what the user has requested, or could have approved. */
  async list(options: {
    userRef: string;
    refs: string[];
    taskId?: string;
    onlyPending?: boolean;
    onlyOwn?: boolean;
  }): Promise<StoredRequest[]> {
    const { userRef, refs, taskId, onlyPending, onlyOwn } = options;
    const query = this.db(REQUESTS)
      .select(COLUMNS)
      .where(builder => {
        builder.where('requested_by', userRef);
        if (!onlyOwn) {
          builder.orWhereIn(
            'id',
            this.db(APPROVERS).select('request_id').whereIn('entity_ref', refs),
          );
        }
      })
      .orderBy('created_at', 'desc')
      .limit(MAX_ITEMS);
    if (taskId) query.andWhere('task_id', taskId);
    if (onlyPending) query.andWhere('status', 'pending');
    const rows: Row[] = await query;
    return this.withDecisions(this.db, rows);
  }

  async get(id: string): Promise<StoredRequest | undefined> {
    return this.load(this.db, id);
  }

  async getDiffs(id: string): Promise<ChangeDiff[]> {
    const row = await this.db(REQUESTS).select('diffs').where({ id }).first();
    return row ? JSON.parse(row.diffs) : [];
  }

  /**
   * Changes a request while nobody else can. Without the lock, two approvals
   * at the same time would both miss the other one.
   */
  async update<T>(
    id: string,
    fn: (
      request: StoredRequest | undefined,
      changes: {
        setStatus(status: ApprovalStatus): Promise<void>;
        setSeen(time: string): Promise<void>;
        addDecision(decision: StoredDecision): Promise<void>;
      },
    ) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async tx => {
      await tx(REQUESTS).select('id').where({ id }).forUpdate();
      return fn(await this.load(tx, id), {
        setStatus: async status => {
          await tx(REQUESTS).where({ id }).update({ status });
        },
        setSeen: async time => {
          await tx(REQUESTS).where({ id }).update({ last_seen_at: time });
        },
        addDecision: async decision => {
          await tx(DECISIONS).insert({
            request_id: id,
            user_ref: decision.user,
            decision: decision.decision,
            comment: decision.comment ?? null,
            requirements: JSON.stringify(decision.requirements),
            created_at: decision.createdAt,
          });
        },
      });
    });
  }

  private async load(db: Knex, id: string): Promise<StoredRequest | undefined> {
    const rows = (await db(REQUESTS).select(COLUMNS).where({ id })) as Row[];
    return (await this.withDecisions(db, rows))[0];
  }

  private async withDecisions(db: Knex, rows: Row[]): Promise<StoredRequest[]> {
    if (!rows.length) return [];
    const decisions = await db<DecisionRow>(DECISIONS)
      .select()
      .whereIn(
        'request_id',
        rows.map(row => row.id),
      )
      .orderBy('created_at');
    return rows.map(row => ({
      id: row.id,
      taskId: row.task_id,
      title: row.title,
      templateRef: row.template_ref ?? undefined,
      requestedBy: row.requested_by,
      status: row.status,
      allowSelfApproval: Boolean(row.allow_self_approval),
      requirements: JSON.parse(row.requirements),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      lastSeenAt: row.last_seen_at,
      decisions: decisions
        .filter(decision => decision.request_id === row.id)
        .map(decision => ({
          user: decision.user_ref,
          decision: decision.decision,
          comment: decision.comment ?? undefined,
          requirements: JSON.parse(decision.requirements),
          createdAt: decision.created_at,
        })),
    }));
  }
}
