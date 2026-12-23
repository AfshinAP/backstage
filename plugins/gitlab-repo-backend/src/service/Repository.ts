import type { AuditorService } from '@backstage/backend-plugin-api';
import { InputError, NotAllowedError } from '@backstage/errors';
import type { JsonObject } from '@backstage/types';
import { type GitLabClient, segment } from './GitLabClient';

export type Project = {
  id: number;
  name: string;
  path: string;
  webUrl: string;
  defaultBranch: string;
  archived: boolean;
};

type Options = {
  auditor: AuditorService;
  client: GitLabClient;
  project: Project;
  systemRef: string;
  userRef: string;
  can: { update: boolean; merge: boolean };
  getAuthor: () => Promise<{ name: string; email?: string }>;
};

/** One GitLab project, opened by one user who is allowed to read it. */
export class Repository {
  readonly client: Options['client'];
  readonly project: Options['project'];
  readonly systemRef: string;
  readonly userRef: string;
  readonly can: Options['can'];
  readonly getAuthor: Options['getAuthor'];
  private readonly auditor: AuditorService;

  constructor(options: Options) {
    this.auditor = options.auditor;
    this.client = options.client;
    this.project = options.project;
    this.systemRef = options.systemRef;
    this.userRef = options.userRef;
    this.can = options.can;
    this.getAuthor = options.getAuthor;
  }

  /** Path of an endpoint of this project. Segments must be encoded. */
  path(rest: string) {
    return `projects/${this.project.id}/${rest}`;
  }

  assertCan(action: 'update' | 'merge') {
    if (this.can[action]) return;
    throw new NotAllowedError(
      this.project.archived
        ? `GitLab project '${this.project.path}' is archived`
        : `You are not allowed to ${
            action === 'merge' ? 'merge in' : 'change'
          } the repository of ${this.systemRef}`,
    );
  }

  /**
   * Refuses branches that may only change through a merge request. GitLab
   * applies its own rules to the shared token, which can often push anywhere,
   * so they have to be applied to the user here.
   */
  async assertWritableBranch(name: string) {
    this.assertCan('update');
    if (/^refs\//i.test(name) || /[\s\\~^:?*[\]\p{Cc}]/u.test(name)) {
      throw new InputError(`'${name}' is not a valid branch name`);
    }
    if (await this.isProtected(name)) {
      throw new NotAllowedError(
        `Branch '${name}' is protected. Commit to a new branch and open a merge request`,
      );
    }
  }

  /** Also covers branches that do not exist yet. */
  async isProtected(name: string): Promise<boolean> {
    if (name === this.project.defaultBranch) return true;
    const response = await this.client.fetch(
      this.path(`repository/branches/${segment(name)}`),
    );
    if (response.ok) return Boolean((await response.json()).protected);
    if (response.status !== 404) {
      throw new InputError(`Could not look up branch '${name}' in GitLab`);
    }

    for (let page = 1; ; page++) {
      const rules = await this.client.fetch(this.path('protected_branches'), {
        query: { per_page: '100', page: String(page) },
      });
      // A token that may not read the rules is itself bound by them.
      if (rules.status === 403) return false;
      if (!rules.ok) {
        throw new InputError('Could not read the protected branches in GitLab');
      }
      const items: { name: string }[] = await rules.json();
      if (items.some(rule => matchesWildcard(rule.name, name))) return true;
      if (items.length < 100) return false;
    }
  }

  /** Runs a change and records it, with its outcome, in the audit log. */
  async audited<T>(
    eventId: string,
    meta: JsonObject,
    change: () => Promise<T>,
  ): Promise<T> {
    const event = await this.auditor.createEvent({
      eventId,
      severityLevel: 'medium',
      meta: {
        user: this.userRef,
        system: this.systemRef,
        project: this.project.path,
        ...meta,
      },
    });
    try {
      const result = await change();
      if (result instanceof Response && !result.ok) {
        await event.fail({
          error: new Error(`GitLab answered with status ${result.status}`),
        });
      } else {
        await event.success();
      }
      return result;
    } catch (error) {
      await event.fail({ error: error as Error });
      throw error;
    }
  }
}

function matchesWildcard(pattern: string, name: string) {
  const source = pattern
    .split('*')
    .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`).test(name);
}
