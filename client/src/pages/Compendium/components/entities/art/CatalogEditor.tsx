import { useState, type RefObject } from "react";
import { chosen, evidenceLimit, iconByteLimit, tacticalRoles, validRoles, type CatalogPatch, type RoleEvidence } from "shared/domain/encounters/dnd5e/catalog.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useSaveCreatureCatalog } from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { IconPicker } from "./IconPicker.js";
import styles from "./Art.module.css";

type Props = {
  entity: DnD5eEntityDetails;
  campaignId: number | null;
  close: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
};

export function CatalogEditor({ entity, campaignId, close, trigger }: Props) {
  const [initial] = useState(entity);
  const save = useSaveCreatureCatalog();
  const [patch, setPatch] = useState<CatalogPatch>({ expectedRevision: initial.catalog?.revision ?? 0 });
  const [upload, setUpload] = useState<File>();
  const [error, setError] = useState("");
  const icon = patch.icon === undefined ? initial.catalog?.icon : patch.icon;
  const roles = patch.roles === undefined ? initial.catalog?.roles : patch.roles;
  const choices = chosen(roles ?? undefined) ?? [];
  const invalid = patch.roles?.kind === "manual" && !validRoles(patch.roles.value);
  const stale = (entity.catalog?.revision ?? 0) !== patch.expectedRevision;
  const changeIcon = (choice: CatalogPatch["icon"]) => {
    save.reset();
    setError("");
    setUpload(undefined);
    setPatch({ ...patch, icon: choice });
  };
  const changeRoles = (choice: CatalogPatch["roles"]) => {
    setError("");
    setPatch({ ...patch, roles: choice });
  };
  const setEvidence = (value: RoleEvidence[]) =>
    changeRoles(value.length ? { kind: "manual", value } : { kind: "clear" });
  const updateRole = (index: number, entry: RoleEvidence) =>
    setEvidence([...choices.slice(0, index), entry, ...choices.slice(index + 1)]);
  const fieldActions = (field: "icon" | "roles") => <div className={styles.controls}>
    {(["clear", "optOut", null] as const).map(kind => <button key={kind ?? "auto"} type="button"
      aria-pressed={((field === "icon" ? icon : roles)?.kind ?? null) === kind}
      onClick={() => {
        const choice = kind && { kind };
        if (field === "icon") changeIcon(choice);
        else changeRoles(choice);
      }}>{kind === "clear" ? field === "icon" ? "Plain token" : "Clear roles" : kind ? "Opt out of suggestions" : "Allow defaults"}</button>)}
  </div>;

  return <Dialog isOpen title={`Icon and roles · ${initial.name}`} onClose={close} returnFocusRef={trigger} keepScrollOnReturn>
    <form onSubmit={event => {
      event.preventDefault();
      if (stale || invalid || save.isPending || error || (!upload && patch.icon === undefined && patch.roles === undefined)) return;
      save.mutate({ id: initial.templateId, campaignId, patch, upload }, { onSuccess: close });
    }}>
      <fieldset disabled={save.isPending} className={styles.form}>
        <div className={styles.source}>Encounter icon · {initial.source} · {initial.role}</div>
        <IconPicker value={patch.icon === undefined ? initial.iconKey : chosen(icon ?? undefined)}
          onChange={value => changeIcon(value ? { kind: "manual", value } : { kind: "clear" })} />
        {fieldActions("icon")}
        <label className={styles.controls}>Custom PNG · 512 KiB, up to 1024 × 1024
          <input type="file" accept="image/png" disabled={patch.roles !== undefined}
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              if (file.size > iconByteLimit || !file.size || file.type !== "image/png") {
                setUpload(undefined);
                setError("Choose a PNG up to 512 KiB.");
                return;
              }
              changeIcon(undefined);
              setUpload(file);
            }} />
        </label>
        {upload && <div className={styles.controls}>Replace icon with {upload.name}
          <button type="button" onClick={() => changeIcon(undefined)}>Remove upload</button>
        </div>}
        {patch.roles !== undefined && <small>Save role changes before uploading a PNG.</small>}
        <fieldset className={styles.roles} disabled={!!upload}>
          <legend>Tactical roles · GM only</legend>
          {["Primary", "Secondary"].map((label, index) => {
            const entry = choices[index];
            if (index && !choices.length) return null;
            return <div key={label} className={styles.role}>
              <select aria-label={label + " role"} value={entry?.role ?? ""} onChange={event => {
                const role = tacticalRoles.find(r => r === event.target.value);
                if (role) updateRole(index, { role, evidence: "" });
                else setEvidence(choices.filter((_, i) => i !== index));
              }}>
                <option value="">No {label.toLowerCase()} role</option>
                {tacticalRoles.map(role => <option key={role} disabled={choices.some((other, i) => i !== index && role === other.role)}>{role}</option>)}
              </select>
              {entry && <input aria-label={label + " evidence"} placeholder="What ability supports this role?"
                required maxLength={evidenceLimit} value={entry.evidence}
                onChange={event => updateRole(index, { ...entry, evidence: event.target.value })} />}
            </div>;
          })}
          {fieldActions("roles")}
        </fieldset>
        {(error || save.error || stale) && <div role="alert">{error || (stale ? "Choices changed. Reopen to review them." : save.error?.message)}</div>}
      </fieldset>
      <div className={styles.actions}>
        <button className="btn btn-primary" type="submit" disabled={stale || invalid || !!error || save.isPending ||
          (!upload && patch.icon === undefined && patch.roles === undefined)}>Save</button>
        <button className="btn btn-secondary" type="button" disabled={save.isPending} onClick={close}>Cancel</button>
      </div>
    </form>
  </Dialog>;
}
