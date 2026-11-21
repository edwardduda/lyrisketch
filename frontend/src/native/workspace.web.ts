// Vite uses this module for hosted builds to omit the on-device analyzer bundle.
export const workspace = () => undefined
export class Workspace {
  constructor() { throw new Error('Offline workspace storage requires the iOS app.') }
}
