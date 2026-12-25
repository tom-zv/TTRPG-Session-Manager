import type { AiProfileInfo } from "shared/DTO/ai/library.js";
import type { NewChatSetup } from "./useLibrary.js";
import styles from "./Composer.module.css";

/** The note's name, with its folder where two notes share it. */
const label = ({ name, path }: AiProfileInfo, all: readonly AiProfileInfo[]): string => {
  const isShared = all.some(other => other.path !== path && other.name.toLowerCase() === name.toLowerCase());
  return isShared ? `${name} (${path.split("/").slice(2, -1).join("/") || "top"})` : name;
};

/** Which profile the new chat starts with. Nothing where the vault has none. */
export const ProfileRow = ({ setup, onChoose }: { setup: NewChatSetup; onChoose: (path: string | null) => void }) => {
  const { profiles, profile, agent, agentProblem, model, isModelUnknown } = setup;
  // A prompt can name an agent also where the vault has no profile.
  if (profiles.length === 0 && !agent && !agentProblem) return null;
  return (
    <div className={styles.profile}>
      {profiles.length > 0 && (
        <label className={styles.profileChoice}>
          <span>Profile</span>
          <select value={profile?.path ?? ""} onChange={event => onChoose(event.target.value || null)}>
            <option value="">None</option>
            {profiles.map(entry => <option key={entry.path} value={entry.path}>{label(entry, profiles)}</option>)}
          </select>
        </label>
      )}
      {agent && <span className={styles.tag}>{agent.name}</span>}
      {agentProblem && <span className={styles.profileProblem}>{agentProblem}</span>}
      {profile?.readOnly && <span className={styles.tag}>Read-only</span>}
      {isModelUnknown && <span className={styles.profileProblem}>The model “{model}” is not known: the usual one answers.</span>}
      {profile?.problems.map(problem => <span key={problem} className={styles.profileProblem}>{problem}</span>)}
    </div>
  );
};
