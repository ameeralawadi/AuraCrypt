import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { desktop, Message, secret, size, useWorkspace, Vault } from "../workspace";
import { validateVault, VaultDraft } from "../vaultValidation";
import { useDialogFocus } from "./useDialogFocus";


const blank: VaultDraft = {
  type: "standard",
  name: "",
  capacity: "10",
  primary: "",
  primaryConfirm: "",
  hidden: "",
  hiddenConfirm: "",
  recovery: false,
  separation: false,
};

const titles = [
  "What kind of vault?",
  "Name it and pick a size",
  "Set the vault password",
  "Check and create",
];

export function useVaultsPage() {
  const {
    vaults,
    online,
    vaultDirectory,
    send,
    request,
    notify,
    refresh,
    vaultIntent,
    clearVaultIntent,
  } = useWorkspace();
  const [wizard, setWizard] = useState(false),
    [step, setStep] = useState(1),
    [draft, setDraft] = useState<VaultDraft>(blank),
    [errors, setErrors] = useState<Record<string, string>>({}),
    [focusAttempt, setFocusAttempt] = useState(0),
    [savedAck, setSavedAck] = useState(false),
    [creating, setCreating] = useState(false),
    [formError, setFormError] = useState(""),
    [target, setTarget] = useState<Vault | null>(null),
    [password, setPassword] = useState(""),
    [opening, setOpening] = useState(false),
    [unlockError, setUnlockError] = useState(""),
    [deleting, setDeleting] = useState<Vault | null>(null),
    [deleteName, setDeleteName] = useState(""),
    [deleteBusy, setDeleteBusy] = useState(false),
    [deleteError, setDeleteError] = useState("");

  const launchWizard = () => {
    setWizard(true);
    setStep(1);
    setDraft({ ...blank });
    setErrors({});
    setSavedAck(false);
    setFormError("");
  };
  const closeWizard = () => {
    if (creating) return;
    setWizard(false);
    setDraft({ ...blank });
    setSavedAck(false);
  };
  const wizardRef = useDialogFocus(wizard, creating, closeWizard);
  const mounted = useRef(true);
  useEffect(() => () => {
    mounted.current = false;
  }, []);

  useEffect(() => {
    if (vaultIntent === "create") {
      // Open the wizard once the page has finished sliding in, so the transition doesn't play behind it.
      const pageIn = document.querySelector(".page-enter")?.getAnimations() ?? [];
      void Promise.all(pageIn.map((a) => a.finished.catch(() => undefined))).then(() => {
        if (!mounted.current) return;
        setWizard(true);
        setStep(1);
        setDraft({ ...blank });
        setErrors({});
        setSavedAck(false);
        setFormError("");
      });
    }
    if (vaultIntent === "open")
      void request<Vault | null>("vault-import")
        .then((vault) => {
          if (vault) {
            refresh();
            setTarget(vault);
            setPassword("");
            setUnlockError("");
          }
        })
        .catch((error) => notify(error.message));
    if (vaultIntent) clearVaultIntent();
  }, [vaultIntent, clearVaultIntent, request, refresh, notify]);
  useEffect(
    () =>
      desktop?.onMessage((raw) => {
        const m = JSON.parse(raw) as Message;
        if (m.action === "vault_created") {
          setCreating(false);
          if (m.success) {
            setWizard(false);
            setDraft({ ...blank });
            setSavedAck(false);
          } else
            setFormError(
              m.message ||
                "Could not create this vault. Check the name and available disk space.",
            );
        }
        if (m.action === "vault_mounted") {
          setOpening(false);
          if (m.success) {
            setTarget(null);
            setPassword("");
            setUnlockError("");
          } else
            setUnlockError(
              m.message ||
                "Could not open the vault. Check the password and try again.",
            );
        }
        if (m.action === "backend_status" && !m.success) {
          setCreating(false);
          setOpening(false);
          setFormError("Engine disconnected. Restart AuraCrypt and try again.");
        }
      }),
    [],
  );
  useLayoutEffect(() => {
    if (!wizard || !focusAttempt) return;
    // Run once at the failed submission's commit, before a new keystroke can
    // change which field is invalid. Deferred focusing can steal later input.
    wizardRef.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  }, [focusAttempt, wizard, wizardRef]);
  const update = <K extends keyof VaultDraft>(key: K, value: VaultDraft[K]) => {
    setDraft((old) => ({ ...old, [key]: value }));
    setErrors((old) => ({ ...old, [key]: "" }));
  };
  const valid = (number: number) =>
    !Object.keys(validateVault(draft, number)).length;
  const move = (next: number) => {
    if (next < step) {
      setStep(next);
      setErrors({});
      return;
    }
    for (let number = 1; number < next; number++) {
      const issues = validateVault(draft, number);
      if (Object.keys(issues).length) {
        setStep(number);
        setErrors(issues);
        setFocusAttempt((attempt) => attempt + 1);
        return;
      }
    }
    setErrors({});
    setStep(next);
  };
  const destination = `${vaultDirectory.replace(/[\\/]+$/, "")}\\${draft.name.trim() || "Vault name"}.vault`,
    bytes = Number(draft.capacity) * 1024 ** 3,
    acksOk =
      draft.recovery &&
      savedAck &&
      (draft.type !== "separate" || draft.separation);
  const open = (vault: Vault) => {
    setTarget(vault);
    setPassword("");
    setUnlockError("");
  };
  const existing = async () => {
    try {
      const vault = await request<Vault | null>("vault-import");
      if (vault) {
        refresh();
        open(vault);
      }
    } catch (error) {
      notify((error as Error).message);
    }
  };
  const create = () => {
    if (!valid(2) || !valid(3)) {
      move(4);
      return;
    }
    setCreating(true);
    setFormError("");
    send("vault-create", {
      name: draft.name.trim(),
      sizeGB: Number(draft.capacity),
      isDeniable: draft.type === "separate",
      primaryPassword: secret(draft.primary),
      hiddenPassword: secret(draft.type === "separate" ? draft.hidden : ""),
    });
  };
  const remove = async () => {
    if (!deleting || deleteName !== deleting.name) return;
    setDeleteBusy(true);
    setDeleteError("");
    try {
      await request("vault-delete", {
        path: deleting.path,
        name: deleteName,
        token: deleting.deleteToken,
      });
      setDeleting(null);
      setDeleteName("");
      refresh();
      notify("Vault moved to the Recycle Bin.", "success");
    } catch (error) {
      setDeleteError((error as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };
  const active = vaults.find((v) => v.mounted);

  const stepIndex = creating ? 4 : step - 1;
  const stepMeta = [
    {
      label: "Vault type",
      sub: draft.type === "standard" ? "Standard" : "Separate volumes",
    },
    {
      label: "Name & size",
      sub: draft.name.trim()
        ? `${draft.name.trim()} · ${draft.capacity || "?"} GB`
        : "",
    },
    { label: "Password", sub: valid(3) ? "Set" : "" },
    { label: "Review", sub: "" },
  ];
  const stepLabel = creating ? "Creating" : `Step ${step} of 4`;
  const title = creating ? `Creating ${draft.name.trim()}` : titles[step - 1];
  const review = [
    {
      k: "Type",
      v: draft.type === "standard" ? "Standard" : "Separate volumes",
    },
    { k: "File", v: `${draft.name.trim()}.vault` },
    { k: "Capacity", v: size(bytes) },
    { k: "Encryption", v: "AES-256-XTS · Argon2id" },
    { k: "Location", v: vaultDirectory || "—" },
  ];
  return {
    acksOk, active, bytes, closeWizard, create, creating, deleteBusy, deleteError, deleteName,
    deleting, destination, draft, errors, existing, formError, launchWizard, move, online, open,
    opening, password, remove, review, savedAck, send, setDeleteError, setDeleteName, setDeleting,
    setOpening, setPassword, setSavedAck, setTarget, setUnlockError, step, stepIndex, stepLabel,
    stepMeta, target, title, unlockError, update, valid, vaults, wizard, wizardRef,
  };
}
