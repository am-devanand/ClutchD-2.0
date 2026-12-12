/**
 * Accessibility model for a job card.
 *
 * A card exposes two independent controls: the card body navigates to the job
 * detail, and the optional action button performs that action. They are kept as
 * separate values (and rendered as siblings) so a screen reader can move from
 * the card to Start journey / Start work / Create invoice / View invoice instead
 * of having the action swallowed by the card's accessible container.
 */

export interface A11yControl {
  role: "button";
  label: string;
  hint: string;
}

export interface JobCardA11y {
  card: A11yControl;
  action: A11yControl | null;
}

export interface JobCardA11yInput {
  title: string;
  reference: string;
  cardHint: string;
  actionLabel?: string | null;
  actionHint?: string | null;
}

export function jobCardA11y(input: JobCardA11yInput): JobCardA11y {
  const cardLabel = input.reference
    ? `${input.title}, ${input.reference}`
    : input.title;
  const actionLabel = input.actionLabel?.trim();

  return {
    card: {
      role: "button",
      label: cardLabel,
      hint: input.cardHint,
    },
    action: actionLabel
      ? {
          role: "button",
          label: actionLabel,
          hint: input.actionHint ?? actionLabel,
        }
      : null,
  };
}
