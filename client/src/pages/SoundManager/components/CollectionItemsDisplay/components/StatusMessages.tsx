import React from 'react';
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from 'src/components/EmptyState/EmptyState.js';

interface StatusMessagesProps {
  isLoading: boolean;
  error: Error | null;
  isEmpty: boolean;
  onRetry?: () => void;
}

const SKELETON_ROWS = [0, 1, 2];

const StatusMessages: React.FC<StatusMessagesProps> = ({
  isLoading,
  error,
  isEmpty,
  onRetry,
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
        <EmptyState compact headingLevel={4} title={onRetry ? "Could not load tracks" : error.message}
          action={onRetry && <Button size="sm" onClick={onRetry}>Retry</Button>} />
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
