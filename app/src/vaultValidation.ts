export type VaultDraft = {
  type: "standard" | "separate";
  name: string;
  capacity: string;
  primary: string;
  primaryConfirm: string;
  hidden: string;
  hiddenConfirm: string;
  recovery: boolean;
  separation: boolean;
};
export function validateVault(
  draft: VaultDraft,
  step: number,
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (step === 2) {
    if (
      !draft.name.trim() ||
      draft.name.trim().length > 120 ||
      /[<>:"/\\|?*]/.test(draft.name.trim()) ||
      Array.from(draft.name).some(
        (character) => character.charCodeAt(0) < 32,
      ) ||
      /[. ]$/.test(draft.name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(draft.name.trim())
    )
      errors.name =
        "Enter a valid vault name, without reserved names or path separators.";
    if (
      !Number.isInteger(Number(draft.capacity)) ||
      Number(draft.capacity) < 1 ||
      Number(draft.capacity) > 500
    )
      errors.capacity = "Choose a whole number from 1 to 500 GB.";
  }
  if (step === 3) {
    if (!draft.primary || draft.primary.includes("\0"))
      errors.primary = "Enter a password without null characters.";
    else if (Array.from(draft.primary).length < 12)
      errors.primary = "Use a password of at least 12 characters.";
    if (draft.primaryConfirm !== draft.primary || !draft.primaryConfirm)
      errors.primaryConfirm = "The primary passwords must match.";
    if (draft.type === "separate") {
      if (
        !draft.hidden ||
        draft.hidden === draft.primary ||
        draft.hidden.includes("\0")
      )
        errors.hidden = "Enter a different password without null characters.";
      else if (Array.from(draft.hidden).length < 12)
        errors.hidden = "Use a password of at least 12 characters.";
      if (!draft.hiddenConfirm || draft.hiddenConfirm !== draft.hidden)
        errors.hiddenConfirm = "The second passwords must match.";
      if (!draft.separation)
        errors.separation = "Acknowledge the limits of separate volumes.";
    }
    if (!draft.recovery)
      errors.recovery =
        "Confirm that you understand the password recovery limit.";
  }
  return errors;
}
