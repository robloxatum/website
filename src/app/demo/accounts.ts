// The fake accounts scripts/demo-seed.mjs makes. No imports: that script reads this file too.
export const DEMO_ACCOUNTS = {
  owner: { label: "Owner", name: "Olive Owner", about: "Everything, plus roles, deleting accounts and the activity log.", start: "/officer" },
  officer: { label: "Officer", name: "Oscar Officer", about: "The officer portal: events, codes, raffles, polls and teams.", start: "/officer" },
  director: { label: "Director", name: "Dana Director", about: "Same access as an officer, with the Director title.", start: "/officer" },
  committee: { label: "Committee", name: "Cam Committee", about: "A member with a title. Checked in to the live event.", start: "/profile" },
  member: { label: "Member", name: "Mia Member", about: "A regular member. Checked in to the live event.", start: "/play" },
  deleted: { label: "Deleted account", name: "Dee Deleted", about: "Shows what they see when sign-in is refused.", start: "/" },
} as const;

export type DemoAccount = keyof typeof DEMO_ACCOUNTS;

export const demoEmail = (who: DemoAccount) => `demo-${who}@umich.edu`;
