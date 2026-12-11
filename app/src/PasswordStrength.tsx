import { passwordFeedback } from "./password-strength";

export function PasswordStrength({ value, id }: { value: string; id: string }) {
  const { rating, message } = passwordFeedback(value);
  return (
    <span className="password-strength" data-strength={rating.level} id={id}>
      <span className="password-strength-summary" role="status" aria-live="polite" aria-atomic="true">
        <span className="password-strength-heading">
          <span>Password strength:</span>{" "}
          <strong className="password-strength-rating">{rating.label}</strong>
        </span>
        <span className="password-strength-track" aria-hidden="true">
          {[1, 2, 3].map((part) => <span className={part <= rating.score ? "is-active" : ""} key={part} />)}
        </span>
        <small className="password-strength-guidance">{message}</small>
      </span>
    </span>
  );
}
