import { createHash, randomBytes } from 'node:crypto';
import type { AuthService, CacheService } from '@backstage/backend-plugin-api';
import {
  AuthenticationError,
  InputError,
  NotAllowedError,
} from '@backstage/errors';
import type { IdeSession } from '@internal/backstage-plugin-gitlab-repo-common';
import type { UserCredentials } from '../service/RepositoryService';

type StoredSession = {
  systemRef: string;
  userRef: string;
  /** Can only be used to act as the user inside the backend. */
  limitedToken: string;
};

const TOKEN_PATTERN = /^[\w-]{43}$/;

/** The cache never holds a usable session token. */
const toKey = (token: string) =>
  `ide-session:${createHash('sha256').update(token).digest('hex')}`;

/**
 * The Web IDE keeps one token for as long as it is open, while Backstage
 * tokens last an hour. So the IDE gets a session token, and the tab renews the
 * session behind it. The token opens one System for one user.
 */
export class IdeSessions {
  constructor(
    private readonly options: { auth: AuthService; cache: CacheService },
  ) {}

  /** Pass the token of a running session to renew it. */
  async open(
    systemRef: string,
    credentials: UserCredentials,
    token: string = randomBytes(32).toString('base64url'),
  ): Promise<IdeSession> {
    if (!TOKEN_PATTERN.test(token)) throw new InputError('Invalid session');
    const { userEntityRef: userRef } = credentials.principal;
    const current = await this.read(token);
    // A session that is gone may be restored, for example when the computer
    // was asleep. Otherwise unsaved work in the IDE would be lost.
    if (
      current &&
      (current.userRef !== userRef || current.systemRef !== systemRef)
    ) {
      throw new NotAllowedError('The session belongs to someone else');
    }

    const limited = await this.options.auth.getLimitedUserToken(credentials);
    const session: StoredSession = {
      systemRef,
      userRef,
      limitedToken: limited.token,
    };
    await this.options.cache.set(toKey(token), session, {
      ttl: Math.max(limited.expiresAt.getTime() - Date.now(), 1),
    });
    return { token, expiresAt: limited.expiresAt.toISOString() };
  }

  async close(token: string, credentials: UserCredentials): Promise<void> {
    const current = await this.read(token);
    if (current?.userRef === credentials.principal.userEntityRef) {
      await this.options.cache.delete(toKey(token));
    }
  }

  async authenticate(
    token: string | undefined,
    systemRef: string,
  ): Promise<UserCredentials> {
    const session =
      token && TOKEN_PATTERN.test(token) ? await this.read(token) : undefined;
    if (!session || session.systemRef !== systemRef) {
      throw new AuthenticationError('The IDE session is missing or expired');
    }
    const { auth } = this.options;
    const credentials = await auth.authenticate(session.limitedToken, {
      allowLimitedAccess: true,
    });
    if (!auth.isPrincipal(credentials, 'user')) {
      throw new AuthenticationError('The IDE session has no user');
    }
    return credentials;
  }

  private read(token: string) {
    return this.options.cache.get<StoredSession>(toKey(token));
  }
}
