import { isHttpUrl } from "../lib/format";
import { IconArrowRight } from "./Icons";

/** "Visit" button shown next to a link field; opens the link in a new tab. */
export function VisitButton({ url }: { url: string }) {
  const href = url.trim();
  if (!isHttpUrl(href)) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="btn-quiet shrink-0 !px-3.5"
      aria-label="Visit link (opens in a new tab)"
    >
      <IconArrowRight size={18} />
      Visit
    </a>
  );
}
