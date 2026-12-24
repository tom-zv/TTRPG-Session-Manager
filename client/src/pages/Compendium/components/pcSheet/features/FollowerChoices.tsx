import { ChoiceFields } from "./ChoiceFields.js";
import styles from "./FeaturesTab.module.css";
import { followerError, type HeldChoices } from "./useHeldChoices.js";

/** The questions an edit opens on the features that follow the edited one, answered in the same save. */
export function FollowerChoices({ held, errors }: { held: HeldChoices; errors: Record<string, string> }) {
  return held.followers.map(node => (
    <div key={node.id} role="group" aria-label={`${node.follows!.name} follows this change`}>
      <p className={styles.muted}>{node.follows!.name} casts with an ability this change takes away. Choose another.</p>
      <ChoiceFields definitions={node.reached} value={node.drafts} onChange={drafts => held.setDrafts(drafts, node)} owner={node.option} feature={node.follows} node={node}
        errors={Object.fromEntries(node.reached.flatMap(choice => errors[followerError(node, choice)] ? [[choice.key, errors[followerError(node, choice)]]] : []))} />
    </div>
  ));
}
