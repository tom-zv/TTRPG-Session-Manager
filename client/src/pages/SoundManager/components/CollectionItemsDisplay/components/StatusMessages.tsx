import React from 'react';
import { EmptyState } from 'src/components/EmptyState/EmptyState.js';

interface StatusMessagesProps {
  isLoading: boolean;
  error: Error | null;
  isEmpty: boolean;
}

const SKELETON_ROWS = [0, 1, 2];

export const StatusMessages: React.FC<StatusMessagesProps> = ({
  isLoading,
  error,
  isEmpty
}) => {
  if (isLoading) {
    return (
      <div className="collection-status-messages" data-status="loading" aria-busy="true">
        <span className="visually-hidden" role="status">Loading audio items...</span>
        {SKELETON_ROWS.map((row) => (
          <span key={row} className="skeleton collection-skeleton-row" aria-hidden="true" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="collection-status-messages" data-status="error" role="alert">
        <EmptyState compact headingLevel={4} title={error.message} />
      </div>
    );
  }

  if (isEmpty) {
    return (
      <div className="collection-status-messages" data-status="empty">
        <EmptyState compact headingLevel={4} title="No audio items found." />
      </div>
    );
  }

  return null;
};

export default StatusMessages;
