/**
 * Which enquiries a user may see. Admins see everything; staff see only the enquiries
 * they added themselves and the ones an admin assigned to them.
 * Applied to every read and write of enquiries (list, details, export, stats, reports).
 */
export function visibleTo(user) {
  if (user?.role === 'admin') return {};
  if (!user?._id) return { _id: null }; // no user: nothing is visible
  return { $or: [{ createdBy: user._id }, { assignedTo: user._id }] };
}
