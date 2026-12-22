import { TABLES } from './surfaces.js';

export const SCREENS = ['library', 'recording', 'record', 'actions', 'search', 'activity', 'settings', 'dictate', 'welcome'];

export const ROLES = {
  owner: {
    screens: SCREENS,
    private: ['recording', 'search'],
    writes: TABLES,
  },
  assistant: {
    screens: ['library', 'recording', 'actions', 'search', 'settings', 'welcome'],
    private: [],
    writes: ['action_items', 'activity'],
  },
  viewer: {
    screens: ['library', 'recording', 'actions', 'search', 'settings', 'welcome'],
    private: [],
    writes: [],
  },
};

let session = null;

export function setSession(next) { session = next; }
export function getSession() { return session; }

export function localOwnerSession() {
  return { userId: 'local-owner', displayName: 'You', roles: ['owner'], local: true };
}

export function accountSession(user) {
  if (!user) return localOwnerSession();
  return { userId: user.id, displayName: user.email ?? 'You', email: user.email ?? null, roles: ['owner'], local: false };
}

function grants(list) {
  if (!session || !Array.isArray(session.roles)) return [];
  return session.roles.flatMap((r) => (Object.hasOwn(ROLES, r) ? ROLES[r][list] : []));
}

export const canReach = (screen) => grants('screens').includes(screen);
export const canSeePrivate = (screen) => grants('private').includes(screen);
export const canWrite = (surface) => grants('writes').includes(surface);

export function landingScreen() {
  return SCREENS.find(canReach) ?? null;
}

export function roleRemovalCheck({ actorId, targetId, targetRoles, role, ownersLeft, confirmed }) {
  const lastOwner = role === 'owner' && targetRoles.includes('owner') && ownersLeft <= 1;
  if (lastOwner && actorId === targetId && !confirmed) {
    return { allowed: false, needs: 'confirm', message: 'You are the last owner. Removing this role locks everyone out of settings and sharing.' };
  }
  if (lastOwner && actorId !== targetId) {
    return { allowed: false, message: 'There must always be at least one owner.' };
  }
  return { allowed: true };
}

export class PermissionError extends Error {
  constructor(what) {
    super(`Not allowed: ${what}`);
    this.name = 'PermissionError';
  }
}
