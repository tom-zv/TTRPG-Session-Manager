let publish: ((encounterId: number, requesterId: number) => void) | undefined;

export function onProposalChange(listener: typeof publish) {
  publish = listener;
}

export function proposalChanged(encounterId: number, requesterId: number) {
  try {
    publish?.(encounterId, requesterId);
  } catch (error) {
    console.error("Could not signal committed proposal change", error);
  }
}
