import {
  createApiRef,
  OAuthApi,
  OpenIdConnectApi,
  ProfileInfoApi,
  SessionApi,
  BackstageIdentityApi,
} from '@backstage/core-plugin-api';

export const keycloakAuthApiRef = createApiRef<
  OAuthApi &
    OpenIdConnectApi &
    ProfileInfoApi &
    SessionApi &
    BackstageIdentityApi
>({
  id: 'auth.keycloak',
});
