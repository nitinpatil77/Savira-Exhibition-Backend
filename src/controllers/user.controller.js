import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import Enquiry from '../models/Enquiry.js';
import AppError from '../utils/AppError.js';
import logger from '../utils/logger.js';
import { validateUser } from '../utils/validators.js';

const toPublicUser = (user) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  role: user.role,
  active: user.active,
  lastLoginAt: user.lastLoginAt || null,
  createdAt: user.createdAt,
});

export async function listUsers(_req, res) {
  const users = await Admin.find().sort({ active: -1, role: 1, name: 1 });
  res.json({ users: users.map(toPublicUser) });
}

export async function createUser(req, res) {
  const { data, errors } = validateUser(req.body, { isNew: true });
  if (errors) throw new AppError(400, 'Please correct the highlighted fields.', errors);

  if (await Admin.exists({ email: data.email })) {
    throw new AppError(409, 'A user with this email already exists', { email: 'A user with this email already exists' });
  }
  const user = await Admin.create(data); // password hashed by the model's pre-save hook
  logger.info(`User created: ${user.email} (${user.role}) by ${req.admin.email}`);
  res.status(201).json({ user: toPublicUser(user) });
}

/** At least one active admin must remain, so nobody can lock everyone out of user management. */
async function assertAnotherActiveAdmin(user) {
  const others = await Admin.countDocuments({ _id: { $ne: user._id }, role: 'admin', active: true });
  if (!others) throw new AppError(400, 'At least one active admin is required');
}

export async function updateUser(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError(404, 'User not found');
  const user = await Admin.findById(req.params.id);
  if (!user) throw new AppError(404, 'User not found');

  const { data, errors } = validateUser(req.body, { isNew: false });
  if (errors) throw new AppError(400, 'Please correct the highlighted fields.', errors);

  const isSelf = user._id.equals(req.admin._id);
  const losesAdmin = user.role === 'admin' && user.active && ((data.role && data.role !== 'admin') || data.active === false);
  if (losesAdmin) {
    if (isSelf) throw new AppError(400, 'You cannot remove your own admin access or deactivate yourself');
    await assertAnotherActiveAdmin(user);
  }

  if (data.email && data.email !== user.email && (await Admin.exists({ email: data.email, _id: { $ne: user._id } }))) {
    throw new AppError(409, 'A user with this email already exists', { email: 'A user with this email already exists' });
  }

  const renamed = data.name && data.name !== user.name;
  Object.assign(user, data);
  await user.save();
  // Keep the name shown on their assigned leads up to date.
  if (renamed) await Enquiry.updateMany({ assignedTo: user._id }, { assignedToName: user.name });

  const changes = Object.keys(data).map((k) => (k === 'password' ? 'password reset' : k));
  logger.info(`User updated: ${user.email} (${changes.join(', ') || 'no changes'}) by ${req.admin.email}`);
  res.json({ user: toPublicUser(user) });
}

/** GET /api/users/team: active users (names only) for assignment pickers and filters. */
export async function listTeam(_req, res) {
  const users = await Admin.find({ active: true }).select('name role').sort({ name: 1 });
  res.json({ team: users.map((u) => ({ id: u._id, name: u.name, role: u.role })) });
}
