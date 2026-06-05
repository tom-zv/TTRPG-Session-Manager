import React from "react";
import { FiEdit3 } from "react-icons/fi";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { PageHeader } from "src/components/PageHeader/PageHeader.js";

/** Placeholder until session notes exist. */
export const Notes: React.FC = () => (
  <div className="page-container page-container--narrow">
    <PageHeader title="Notes" />
    <EmptyState icon={<FiEdit3 />} title="Session notes are coming">
      <p>Keep campaign notes, session recaps and handouts next to your encounters.</p>
    </EmptyState>
  </div>
);
