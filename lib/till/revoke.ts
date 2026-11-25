import { TillDevice } from '@/lib/models/TillDevice'

/**
 * Cuts off every caisse a user paired. Called wherever that user is closed,
 * demoted below manager, deleted or has their password changed: a token handed
 * out on the strength of an account must not outlive what that account was.
 */
export async function revokeTillDevicesOf(userId: unknown, why: string): Promise<number> {
  const res = await TillDevice.updateMany(
    { 'pairedBy.user': userId, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedBy: why } }
  )
  return res.modifiedCount
}
