import { normalizeRepoUrl } from './appChecks';

describe('normalizeRepoUrl', () => {
  it.each([
    'https://gitlab.example.com/Group/app',
    'https://gitlab.example.com/group/app.git/',
    'https://user@gitlab.example.com:8443/group/app.git',
    'git@gitlab.example.com:group/app.git',
    'ssh://git@gitlab.example.com:2222/group/app.git',
  ])('reads %s', url => {
    expect(normalizeRepoUrl(url)).toBe('gitlab.example.com/group/app');
  });
});
