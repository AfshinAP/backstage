export interface Config {
  vault?: {
    /** URL of Vault, without `/v1`. */
    url: string;
    /**
     * Token that Backstage uses for all requests. Limit its policy to the
     * allowed paths.
     * @visibility secret
     */
    token?: string;
    /** Vault Enterprise only. */
    namespace?: string;
    /** Path of the default KV version 2 secret engine. Defaults to `secret`. */
    secretEngine?: string;
    /**
     * The folders that Components may use. Without an entry here, a
     * `vault.io/secrets-path` annotation has no effect.
     */
    allowedPaths?: Array<{
      /** A folder in the secret engine. Everything below it is included. */
      path: string;
      /** Defaults to `secretEngine`. */
      engine?: string;
      /** Entity refs of the owners whose Components may use the folder. */
      owners: string[];
    }>;
  };
}
