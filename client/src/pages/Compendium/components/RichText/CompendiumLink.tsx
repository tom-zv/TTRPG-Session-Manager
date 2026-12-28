import React from "react";
import { Link, useLocation } from "react-router-dom";
import { compendiumLinkSearch, type CompendiumSection } from "../../hooks/useCompendiumUrl.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";

const COMPENDIUM_PATH = "/compendium";

type CompendiumLinkProps = {
  section: CompendiumSection;
  id: number;
  className?: string;
  onClick?: () => void;
  children: React.ReactNode;
};

/**
 * A link to a record's Compendium page. On the Compendium it keeps the page's other parameters. It always
 * adds a history entry: the router would replace the one of a page that links to itself.
 */
export const CompendiumLink: React.FC<CompendiumLinkProps> = ({ section, id, children, ...link }) => {
  const location = useLocation();
  const viewer = useItemViewer();
  const params = new URLSearchParams(location.pathname === COMPENDIUM_PATH ? location.search : "");
  const view = section === "entities" && viewer?.isGm === false ? "browse" : undefined;
  return <Link replace={false} to={{ pathname: COMPENDIUM_PATH, search: compendiumLinkSearch(params, section, id, view) }} {...link}>{children}</Link>;
};
