import { Link } from "react-router";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty } from "../../components/ui/Status.tsx";

/**
 * Honest placeholder for routes whose feature belongs to a later milestone
 * (docs/spec.md §27). A button existing is not a finished feature (§27.2).
 */
export function ComingSoon({ title, lead, milestone, what }: { title: string; lead: string; milestone: string; what: string }) {
  return (
    <>
      <PageHeader title={title} lead={lead} />
      <Empty title="Non ancora disponibile">
        <p>
          {what} Arriva con la milestone <strong>{milestone}</strong>.
        </p>
        <p>
          Intanto puoi <Link to="/dispense">creare una dispensa</Link> o <Link to="/negozi">guardare i negozi</Link>.
        </p>
      </Empty>
    </>
  );
}
