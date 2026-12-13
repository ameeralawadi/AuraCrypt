import { useState } from "react";
import { PasswordStrength } from "../PasswordStrength";

export function PasswordField({
  id,
  label,
  value,
  onChange,
  error,
  showStrength = false,
  autoComplete = "new-password",
  initialFocus = false,
  invalid = false,
  describedBy,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  showStrength?: boolean;
  autoComplete?: string;
  initialFocus?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className={`field ${error || invalid ? "error" : ""}`}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="password-control">
        <input
          id={id}
          name={id}
          data-initial-focus={initialFocus || undefined}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={!!(error || invalid)}
          aria-describedby={
            [
              showStrength ? `${id}-strength` : "",
              error ? `${id}-error` : "",
              describedBy || "",
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
        />
        <button
          type="button"
          className="text-button"
          aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`}
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        >
          {visible ? "Hide" : "Show"}
        </button>
      </div>
      {showStrength && <PasswordStrength value={value} id={`${id}-strength`} />}
      {error && (
        <small id={`${id}-error`} className="field-error">
          {error}
        </small>
      )}
    </div>
  );
}
