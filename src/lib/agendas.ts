import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { getFirebase } from './firebase';
import type { Agenda, SpaceKind } from './types';
import { isWorkSpace } from './spaces';

const db = () => getFirebase().db;
const agendaRef = (id: string) => doc(db(), 'agendas', id);
const inviteRef = (code: string) => doc(db(), 'agendaInvites', code);

export interface InviteInfo {
  agendaId: string;
  name: string;
  ownerName: string;
  /** Assente negli inviti creati prima degli spazi Lavoro: vale 'casa' */
  kind?: SpaceKind;
  /** Scadenza del link (assente negli inviti creati prima della scadenza automatica) */
  expiresAt?: Timestamp;
}

/** Validità di un link di invito: dopo va rigenerato da chi gestisce lo spazio. */
export const INVITE_DAYS = 14;

export const newInviteExpiry = () => Timestamp.fromMillis(Date.now() + INVITE_DAYS * 86_400_000);

/** true se il link di invito è scaduto (gli inviti senza scadenza restano validi). */
export const inviteExpired = (expiresAt: Timestamp | Date | null | undefined, now = Date.now()) =>
  !!expiresAt && (expiresAt instanceof Date ? expiresAt.getTime() : expiresAt.toMillis()) <= now;

const inviteData = (agendaId: string, name: string, ownerName: string, kind: SpaceKind, expiresAt?: Timestamp) => ({
  agendaId,
  name,
  ownerName,
  kind,
  ...(expiresAt ? { expiresAt } : {}),
});

function newInviteCode(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export const inviteLink = (code: string) => `${window.location.origin}/unisciti/${code}`;

export function subscribeAgendas(uid: string, onData: (agendas: Agenda[]) => void, onError: (e: Error) => void) {
  const q = query(collection(db(), 'agendas'), where('members', 'array-contains', uid));
  return onSnapshot(
    q,
    { includeMetadataChanges: true },
    (snap) =>
      onData(
        snap.docs
          .map((d) => ({ ...(d.data() as Omit<Agenda, 'id' | 'pending'>), id: d.id, pending: d.metadata.hasPendingWrites }))
          .sort((a, b) => a.name.localeCompare(b.name, 'it')),
      ),
    onError,
  );
}

export async function createAgenda(uid: string, ownerName: string, name: string, kind: SpaceKind = 'casa'): Promise<string> {
  const ref = doc(collection(db(), 'agendas'));
  const code = newInviteCode();
  const expires = newInviteExpiry();
  const batch = writeBatch(db());
  batch.set(ref, {
    name: name.trim(),
    kind,
    ownerId: uid,
    members: [uid],
    ...(kind === 'lavoro' ? { admins: [uid] } : {}),
    memberNames: { [uid]: ownerName },
    inviteCode: code,
    inviteExpiresAt: expires,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(inviteRef(code), inviteData(ref.id, name.trim(), ownerName, kind, expires));
  await batch.commit();
  return ref.id;
}

export async function getInvite(code: string): Promise<InviteInfo | null> {
  const snap = await getDoc(inviteRef(code));
  return snap.exists() ? (snap.data() as InviteInfo) : null;
}

export async function joinAgenda(uid: string, displayName: string, code: string, agendaId: string): Promise<void> {
  await updateDoc(agendaRef(agendaId), {
    members: arrayUnion(uid),
    [`memberNames.${uid}`]: displayName,
    joinCode: code,
    updatedAt: serverTimestamp(),
  });
}

/**
 * Un membro esce dall'agenda, oppure chi la gestisce rimuove un membro.
 * Negli spazi Lavoro chi esce viene tolto anche dai titolari.
 * Se chi gestisce rimuove qualcuno (`rotateAs` = nome di chi gestisce), il link di invito
 * viene rigenerato: la persona rimossa non può rientrare con il vecchio link.
 */
export async function removeMember(agenda: Agenda, memberUid: string, rotateAs?: string): Promise<void> {
  const wasAdmin = (agenda.admins ?? []).includes(memberUid);
  const batch = writeBatch(db());
  const code = rotateAs ? newInviteCode() : null;
  const expires = newInviteExpiry();
  batch.update(agendaRef(agenda.id), {
    members: arrayRemove(memberUid),
    ...(wasAdmin ? { admins: arrayRemove(memberUid) } : {}),
    [`memberNames.${memberUid}`]: deleteField(),
    ...(code ? { inviteCode: code, inviteExpiresAt: expires } : {}),
    updatedAt: serverTimestamp(),
  });
  if (code && rotateAs) {
    batch.delete(inviteRef(agenda.inviteCode));
    batch.set(inviteRef(code), inviteData(agenda.id, agenda.name, rotateAs, agenda.kind ?? 'casa', expires));
  }
  await batch.commit();
}

/** Solo il fondatore di uno spazio Lavoro promuove o declassa i titolari. */
export async function setTitolare(agenda: Agenda, memberUid: string, value: boolean): Promise<void> {
  if (!isWorkSpace(agenda) || memberUid === agenda.ownerId) return;
  await updateDoc(agendaRef(agenda.id), {
    admins: value ? arrayUnion(memberUid) : arrayRemove(memberUid),
    updatedAt: serverTimestamp(),
  });
}

export async function renameAgenda(agenda: Agenda, ownerName: string, name: string): Promise<void> {
  const batch = writeBatch(db());
  batch.update(agendaRef(agenda.id), { name: name.trim(), updatedAt: serverTimestamp() });
  batch.set(inviteRef(agenda.inviteCode), inviteData(agenda.id, name.trim(), ownerName, agenda.kind ?? 'casa', agenda.inviteExpiresAt));
  await batch.commit();
}

/** Invalida il link precedente e ne crea uno nuovo. */
export async function regenerateInvite(agenda: Agenda, ownerName: string): Promise<string> {
  const code = newInviteCode();
  const expires = newInviteExpiry();
  const batch = writeBatch(db());
  batch.delete(inviteRef(agenda.inviteCode));
  batch.update(agendaRef(agenda.id), { inviteCode: code, inviteExpiresAt: expires, updatedAt: serverTimestamp() });
  batch.set(inviteRef(code), inviteData(agenda.id, agenda.name, ownerName, agenda.kind ?? 'casa', expires));
  await batch.commit();
  return code;
}

export async function deleteAgenda(agenda: Agenda): Promise<void> {
  const items = await getDocs(collection(db(), 'agendas', agenda.id, 'items'));
  for (let i = 0; i < items.docs.length; i += 400) {
    const batch = writeBatch(db());
    items.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  const batch = writeBatch(db());
  batch.delete(inviteRef(agenda.inviteCode));
  batch.delete(agendaRef(agenda.id));
  await batch.commit();
}
