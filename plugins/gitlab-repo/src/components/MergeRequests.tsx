import { useAppSearchParams } from '@backstage/frontend-plugin-api';
import type { RepositoryInfo } from '@internal/backstage-plugin-gitlab-repo-common';
import { MergeRequestDetails } from './MergeRequestDetails';
import { MergeRequestForm } from './MergeRequestForm';
import { MergeRequestList } from './MergeRequestList';

/** Shows the list, one merge request or the form, depending on the URL. */
export const MergeRequests = (props: { repository: RepositoryInfo }) => {
  const { repository } = props;
  const [params, setParams] = useAppSearchParams();
  const iid = Number(params.get('mr'));
  const showList = () => setParams({ view: 'merge-requests' });
  const showOne = (id: number) =>
    setParams({ view: 'merge-requests', mr: String(id) });

  if (params.get('view') === 'new-merge-request') {
    return (
      <MergeRequestForm
        repository={repository}
        initialSource={params.get('source') ?? ''}
        initialTarget={params.get('target') ?? repository.defaultBranch}
        onCancel={showList}
        onCreated={showOne}
      />
    );
  }
  if (Number.isInteger(iid) && iid > 0) {
    return (
      <MergeRequestDetails
        key={iid}
        iid={iid}
        repository={repository}
        onBack={showList}
      />
    );
  }
  return (
    <MergeRequestList
      repository={repository}
      onCreate={() => setParams({ view: 'new-merge-request' })}
      onOpen={showOne}
    />
  );
};
