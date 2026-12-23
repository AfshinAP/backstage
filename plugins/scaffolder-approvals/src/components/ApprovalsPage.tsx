import { Route, Routes } from 'react-router-dom';
import { RequestDetails } from './RequestDetails';
import { RequestList } from './RequestList';

export const ApprovalsPage = () => (
  <Routes>
    <Route path="/" element={<RequestList />} />
    <Route path="/:id" element={<RequestDetails />} />
  </Routes>
);
