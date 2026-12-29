import { useRef, useState, type RefObject } from "react";
import { useMutation, useQuery, useQueryClient, type QueryFilters } from "@tanstack/react-query";
import type { CampaignDTO, CampaignPartyMemberDTO } from "shared/DTO/campaigns/types.js";
import { isCampaignPartyKey, USER_KEYS } from "src/api/query/keys.js";
import { isFreshRead, useCampaignParty } from "src/api/query/useCampaignQueries.js";
import { getUsers } from "src/api/usersApi.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { FormErrorAlert } from "src/components/FormControls/index.js";
import DnD5eEntityApi from "src/pages/EncounterManager/api/dnd5e/entities/dnd5eEntityApi.js";
import { updateEntityControllersCache } from "src/pages/EncounterManager/services/dnd5e/entityTemplateCache.js";
import styles from "./Campaigns.module.css";

const controllerText = ({ controllers }: CampaignPartyMemberDTO): string =>
  controllers.length === 0
    ? "no player"
    : controllers.map(controller => controller.member ? controller.username : `${controller.username} (not a player here)`).join(", ");

export function PartyController({ campaign, member }: { campaign: CampaignDTO; member: CampaignPartyMemberDTO }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const names = controllerText(member);
  const tone = member.controllers.some(controller => controller.member) ? styles.controllers : styles.controllersWarning;
  if (campaign.archived) return <span className={tone}>{names}</span>;

  return (
    <>
      <button
        type="button"
        ref={button}
        className={styles.playedBy}
        aria-label={`Played by ${names}. Change player for ${member.name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        Played by <span className={tone}>{names}</span>
      </button>
      {open && (
        <PartyControllerDialog
          campaignId={campaign.id}
          member={member}
          returnFocusRef={button}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function PartyControllerDialog({ campaignId, member, returnFocusRef, onClose }: {
  campaignId: number;
  member: CampaignPartyMemberDTO;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const cancel = useRef<HTMLButtonElement>(null);
  // The page stays mounted. Check who shares this PC again before offering to replace them.
  const party = useCampaignParty(campaignId, { refetchOnMount: true });
  const users = useQuery({ queryKey: USER_KEYS.list(), queryFn: getUsers });
  const players = users.data?.filter(user => !user.isGm) ?? [];
  const [choice, setChoice] = useState("");
  const save = useMutation({
    // Never queue a replacement to run later against a different set of players.
    networkMode: "always",
    mutationFn: (userIds: number[]) => DnD5eEntityApi.setControllers(member.entityId, userIds),
    onSettled: async assignment => {
      // Invalidation alone could reuse another campaign's first, pre-save party read.
      const parties: QueryFilters = { predicate: query => isCampaignPartyKey(query.queryKey) };
      await queryClient.cancelQueries(parties);
      if (assignment) updateEntityControllersCache(queryClient, member.entityId, assignment);
      // The change may have committed before the reply was lost. Show the error while reading back.
      else void queryClient.invalidateQueries(parties);
    },
  });

  const ready = party.isFetchedAfterMount && isFreshRead(party) && !!users.data;
  const player = players.find(user => String(user.id) === choice);
  // No selection is distinct from GM only, including when the chosen account disappears.
  const replacement = choice === "gm" ? [] : player ? [player.id] : null;
  const removing = replacement ? member.controllers.filter(controller => !replacement.includes(controller.userId)) : [];
  const changed = replacement && (removing.length > 0 || replacement.length !== member.controllers.length);

  return (
    <Dialog
      isOpen
      title={`Who plays ${member.name}?`}
      onClose={() => { if (!save.isPending) onClose(); }}
      initialFocusRef={cancel}
      returnFocusRef={returnFocusRef}
    >
      <div className={styles.dialogBody}>
        <p>This changes who plays {member.name} in every campaign and encounter. It doesn’t add anyone to a campaign.</p>
        <p>Currently played by {controllerText(member)}.</p>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Played by</span>
          <select
            value={choice}
            disabled={!ready || save.isPending}
            onChange={event => { setChoice(event.target.value); save.reset(); }}
          >
            <option value="">Choose a player</option>
            <option value="gm">GM only</option>
            {players.map(user => <option key={user.id} value={user.id}>{user.username}</option>)}
          </select>
        </label>
        {removing.length > 0 && (
          <p role="status" className={styles.controllersWarning}>
            {removing.map(controller => controller.username).join(", ")} will lose control of {member.name} everywhere.
          </p>
        )}
        <FormErrorAlert error={(save.error ?? party.error ?? users.error)?.message} />
        <div className="dialog-buttons">
          <Button ref={cancel} onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button
            variant={removing.length > 0 ? "danger" : "primary"}
            loading={save.isPending}
            disabled={!ready || !changed}
            onClick={() => { if (changed) save.mutate(replacement, { onSuccess: onClose }); }}
          >
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
