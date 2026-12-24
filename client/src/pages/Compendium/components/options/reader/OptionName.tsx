import type { ReactNode } from "react";
import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import { useItemViewer } from "../../../hooks/useItemViewer.js";
import { OptionLink } from "../../RichText/OptionLink.js";

/** An option's name with its preview, which leads on to its page. */
export function OptionName({ option, children = option.name }: { option: PcCatalogOptionIdentity; /** Other words for it. */ children?: ReactNode }) {
  const viewer = useItemViewer();
  return viewer ? <OptionLink viewer={viewer} option={option}>{children}</OptionLink> : <>{children}</>;
}
