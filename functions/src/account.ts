import { FieldValue, type Firestore } from 'firebase-admin/firestore';

/**
 * Cancellazione dell'account (art. 17 GDPR): rimuove tutto ciò che appartiene all'utente.
 *
 * - users/{uid} con tutte le sottocollezioni (impegni personali, lista, token, abbonamento);
 * - feedTokens e taccaLinks (collegamenti con calendari e Tacca);
 * - familyShares/{uid} (copie degli impegni di lavoro condivise con la famiglia);
 * - negli spazi condivisi esce come farebbe da solo. Se ne è il fondatore, lo spazio passa
 *   a un altro titolare (o, in mancanza, al primo membro); se era l'unico membro, lo spazio
 *   viene eliminato con i suoi impegni.
 * - negli spazi Lavoro viene tolto dagli assegnatari; gli impegni assegnati solo a lui
 *   vengono eliminati (resterebbero senza destinatario).
 *
 * L'account di Firebase Auth si elimina a parte, dopo questa pulizia.
 */
export async function deleteUserData(db: Firestore, uid: string): Promise<{ agendasLeft: number; agendasDeleted: number }> {
  const agendas = await db.collection('agendas').where('members', 'array-contains', uid).get();
  let agendasLeft = 0;
  let agendasDeleted = 0;

  for (const snap of agendas.docs) {
    const a = snap.data() as { ownerId?: string; kind?: string; members?: string[]; admins?: string[]; inviteCode?: string };
    const members = (a.members ?? []).filter((m) => m !== uid);
    const isWork = a.kind === 'lavoro';

    if (!members.length) {
      if (a.inviteCode) await db.collection('agendaInvites').doc(a.inviteCode).delete().catch(() => undefined);
      await db.recursiveDelete(snap.ref);
      agendasDeleted++;
      continue;
    }

    if (isWork) {
      const assigned = await snap.ref.collection('items').where('assignees', 'array-contains', uid).get();
      const writer = db.bulkWriter();
      for (const item of assigned.docs) {
        const rest = ((item.get('assignees') as string[] | undefined) ?? []).filter((m) => m !== uid);
        if (rest.length) writer.update(item.ref, { assignees: rest });
        else writer.delete(item.ref);
      }
      await writer.close();
    }

    const update: Record<string, unknown> = {
      members: FieldValue.arrayRemove(uid),
      [`memberNames.${uid}`]: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (isWork) update.admins = FieldValue.arrayRemove(uid);

    if (a.ownerId === uid) {
      const admins = (a.admins ?? []).filter((m) => m !== uid);
      const newOwner = admins[0] ?? members[0];
      update.ownerId = newOwner;
      if (isWork) update.admins = [...new Set([newOwner, ...admins])];
    }
    await snap.ref.update(update);
    agendasLeft++;
  }

  await db.recursiveDelete(db.collection('familyShares').doc(uid));
  // Indirizzi del feed iCal: smettono subito di funzionare.
  const feeds = await db.collection('feedTokens').where('uid', '==', uid).get();
  await Promise.all(feeds.docs.map((d) => d.ref.delete()));
  const tacca = await db.collection('taccaLinks').where('uid', '==', uid).get();
  await Promise.all(tacca.docs.map((d) => d.ref.delete()));
  await db.recursiveDelete(db.collection('users').doc(uid));
  return { agendasLeft, agendasDeleted };
}
