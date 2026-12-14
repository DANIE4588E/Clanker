/**
 * The desktop workbench (files, browsers and terminals on the right) exists only in the desktop
 * app's web build: index.web.tsx. Phones get nothing, and none of its code.
 */
export function Workbench(_props: { max: number }) {
  return null;
}

export function WorkbenchFloats() {
  return null;
}

export function WorkbenchToggle() {
  return null;
}
