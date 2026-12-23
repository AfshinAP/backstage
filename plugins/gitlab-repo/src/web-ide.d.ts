// @gitlab/web-ide is published without types. This is the part we use of
// https://gitlab.com/gitlab-org/gitlab-web-ide/-/blob/main/packages/web-ide-types/src/config.ts
declare module '@gitlab/web-ide' {
  export type WebIdeConfig = {
    workbenchBaseUrl: string;
    embedderOriginUrl: string;
    extensionsHostBaseUrl?: string;
    crossOriginExtensionHost: boolean;
    gitlabUrl: string;
    projectPath: string;
    ref?: string;
    auth: { type: 'token'; token: string };
    username?: string;
    links: { feedbackIssue: string; userPreferences: string; signIn: string };
    featureFlags?: Record<string, boolean>;
    extensionMarketplaceSettings?: { enabled: false };
    codeSuggestionsEnabled?: boolean;
    telemetryEnabled?: boolean;
  };
  export type WebIde = { ready: Promise<void>; dispose(): void };
  export function start(el: Element, config: WebIdeConfig): Promise<WebIde>;
}
