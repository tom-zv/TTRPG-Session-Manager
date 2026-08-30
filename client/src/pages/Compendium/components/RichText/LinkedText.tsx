import React from "react";
import { RichText } from "./RichText.js";
import { useTextLinks } from "./useTextLinks.js";

type LinkedTextProps = {
  text: string;
  /** Paragraphs, lists and tables instead of one line. */
  block?: boolean;
};

/**
 * Rules text with its mentions as links, or as plain text where `linked` is off (inside a preview).
 * A text without tags asks nothing, so a character sheet's text also renders without the app's query
 * and account providers.
 */
export const LinkedText: React.FC<LinkedTextProps & { linked?: boolean }> = ({ text, block = false, linked = true }) => (
  linked && text.includes("{@") ? <TextWithLinks text={text} block={block} /> : <RichText inline={!block} text={text} />
);

const TextWithLinks: React.FC<LinkedTextProps> = ({ text, block }) => {
  const links = useTextLinks([text]);
  return <RichText inline={!block} text={text} {...links} />;
};
