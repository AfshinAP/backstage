export interface Config {
  consul?: {
    /** URL of the Consul HTTP API, without `/v1`. */
    url: string;
    /**
     * ACL token. Needs `key:read`, `key:list` and `key:write` for the allowed
     * prefixes, and nothing else.
     * @visibility secret
     */
    token?: string;
    /** Defaults to the datacenter of the agent. */
    datacenter?: string;
    /** Consul Enterprise only. */
    namespace?: string;
    /** Consul Enterprise only. */
    partition?: string;
    /**
     * The KV folders that Components may use. Without an entry here, a
     * `consul.io/kv-prefix` annotation has no effect.
     */
    allowedPrefixes?: Array<{
      /** A folder. Everything below it is included. */
      prefix: string;
      /** Entity refs of the owners whose Components may use the folder. */
      owners: string[];
    }>;
  };
}
