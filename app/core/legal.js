let tickedAtSignIn = false;

export function noteTicked(on = true) { tickedAtSignIn = on; }

export function takeTicked() {
  const ticked = tickedAtSignIn;
  tickedAtSignIn = false;
  return ticked;
}

export function legalPending(plan) {
  const legal = plan?.legal;
  return legal?.current && legal.accepted !== legal.current ? legal : null;
}
