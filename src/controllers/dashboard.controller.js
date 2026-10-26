import Admin from '../models/Admin.js';
import Enquiry from '../models/Enquiry.js';
import { buildFilter } from './enquiry.controller.js';
import { visibleTo } from '../utils/visibility.js';
import { CLOSED_STATUSES, DEMO_TIMELINES, LEAD_SOURCES, PRIORITIES, PRODUCTS, STATUSES } from '../utils/constants.js';

export async function getStats(req, res) {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const endOfToday = new Date(startOfToday.getTime() + 24 * 60 * 60 * 1000 - 1);
  const open = { status: { $nin: CLOSED_STATUSES } };
  // Staff: only enquiries they added or that are assigned to them. Admins: everything.
  const v = visibleTo(req.admin);
  const count = (filter) => Enquiry.countDocuments(Object.keys(v).length ? { $and: [v, filter] } : filter);
  const mine = req.admin.role === 'admin' ? {} : { assignedTo: req.admin._id };

  const [total, today, demoRequests, newEnquiries, premium, followUpsDue, overdue, unassigned, myOpen] = await Promise.all([
    count({}),
    count({ createdAt: { $gte: startOfToday } }),
    count({ interestedInDemo: true }),
    count({ status: 'New' }),
    count({ priority: PRIORITIES[0] }),
    count({ ...open, ...mine, nextFollowUpAt: { $ne: null, $lte: endOfToday } }),
    count({ ...open, ...mine, nextFollowUpAt: { $ne: null, $lt: startOfToday } }),
    req.admin.role === 'admin' ? count({ ...open, assignedTo: null }) : 0,
    count({ ...open, assignedTo: req.admin._id }),
  ]);

  res.json({ total, today, demoRequests, newEnquiries, premium, followUpsDue, overdue, unassigned, myOpen });
}

const isConverted = { $cond: [{ $eq: ['$status', 'Converted'] }, 1, 0] };

/**
 * Post-exhibition report: totals, pipeline by status, product-wise interest and
 * conversion, day-wise enquiries, demo timelines and top locations.
 * Optional query: from / to (YYYY-MM-DD).
 */
export async function getReport(req, res) {
  // Staff get a report of their own enquiries only.
  const match = buildFilter({ from: req.query.from, to: req.query.to }, req.admin);
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const [result] = await Enquiry.aggregate([
    { $match: match },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              converted: { $sum: isConverted },
              demoRequested: { $sum: { $cond: ['$interestedInDemo', 1, 0] } },
              demoRequestedConverted: {
                $sum: { $cond: [{ $and: ['$interestedInDemo', { $eq: ['$status', 'Converted'] }] }, 1, 0] },
              },
            },
          },
        ],
        byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
        byProduct: [
          { $unwind: '$interestedProducts' },
          { $group: { _id: '$interestedProducts', count: { $sum: 1 }, converted: { $sum: isConverted } } },
        ],
        byDay: [
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: process.env.TZ } },
              count: { $sum: 1 },
              converted: { $sum: isConverted },
            },
          },
          { $sort: { _id: 1 } },
        ],
        byTimeline: [{ $match: { interestedInDemo: true } }, { $group: { _id: '$demoTimeline', count: { $sum: 1 } } }],
        byPriority: [{ $group: { _id: '$priority', count: { $sum: 1 }, converted: { $sum: isConverted } } }],
        bySource: [{ $group: { _id: { $ifNull: ['$source', 'visitor'] }, count: { $sum: 1 } } }],
        byMember: [
          { $match: { createdByName: { $nin: [null, ''] } } },
          { $group: { _id: '$createdByName', count: { $sum: 1 }, premium: { $sum: { $cond: [{ $eq: ['$priority', PRIORITIES[0]] }, 1, 0] } } } },
          { $sort: { count: -1, _id: 1 } },
        ],
        byAssignee: [
          {
            $group: {
              _id: { $ifNull: ['$assignedTo', null] },
              assigned: { $sum: 1 },
              // Followed up: at least one follow-up logged, or moved on from "New"
              followedUp: {
                $sum: { $cond: [{ $or: [{ $gt: [{ $ifNull: ['$followUpCount', 0] }, 0] }, { $ne: ['$status', 'New'] }] }, 1, 0] },
              },
              followUps: { $sum: { $ifNull: ['$followUpCount', 0] } },
              demoTrial: { $sum: { $cond: [{ $in: ['$status', ['Demo Planned', 'Trial Planned']] }, 1, 0] } },
              converted: { $sum: isConverted },
              closed: { $sum: { $cond: [{ $eq: ['$status', 'Closed'] }, 1, 0] } },
              overdue: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $ne: [{ $ifNull: ['$nextFollowUpAt', null] }, null] },
                        { $lt: ['$nextFollowUpAt', startOfToday] },
                        { $not: [{ $in: ['$status', CLOSED_STATUSES] }] },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              lastFollowUpAt: { $max: '$lastFollowUpAt' },
            },
          },
        ],
        byLocation: [
          { $match: { companyLocation: { $nin: [null, ''] } } },
          { $group: { _id: { $toLower: { $trim: { input: '$companyLocation' } } }, label: { $first: '$companyLocation' }, count: { $sum: 1 } } },
          { $sort: { count: -1, _id: 1 } },
          { $limit: 10 },
        ],
      },
    },
  ]);

  const totals = result.totals[0] || { total: 0, converted: 0, demoRequested: 0, demoRequestedConverted: 0 };
  const statusCount = Object.fromEntries(result.byStatus.map((s) => [s._id, s.count]));
  const productStats = new Map(result.byProduct.map((p) => [p._id, p]));
  // Current names for the assignees (also lists deactivated users who still hold leads)
  const assigneeIds = result.byAssignee.map((a) => a._id).filter(Boolean);
  const users = await Admin.find({ _id: { $in: assigneeIds } }).select('name active');
  const userById = new Map(users.map((u) => [String(u._id), u]));
  const byAssignee = result.byAssignee
    .map(({ _id, ...row }) => ({
      id: _id ? String(_id) : null,
      name: _id ? userById.get(String(_id))?.name || 'Removed user' : 'Unassigned',
      active: _id ? Boolean(userById.get(String(_id))?.active) : true,
      ...row,
    }))
    // Team members by conversions, then workload; "Unassigned" last
    .sort((a, b) => (a.id === null) - (b.id === null) || b.converted - a.converted || b.assigned - a.assigned);

  const priorityCount = Object.fromEntries(result.byPriority.map((p) => [p._id || '', p]));
  const sourceCount = Object.fromEntries(result.bySource.map((s) => [s._id, s.count]));
  const timelineCount = Object.fromEntries(result.byTimeline.map((t) => [t._id || 'Not specified', t.count]));

  // Every current product is listed (zeros included); older product names found in data are kept too.
  const productNames = [...new Set([...PRODUCTS, ...productStats.keys()])];

  res.json({
    totals: {
      total: totals.total,
      followedUp: totals.total - (statusCount.New || 0),
      demoPlanned: statusCount['Demo Planned'] || 0,
      trialPlanned: statusCount['Trial Planned'] || 0,
      converted: totals.converted,
      closed: statusCount.Closed || 0,
      demoRequested: totals.demoRequested,
      demoRequestedConverted: totals.demoRequestedConverted,
    },
    byStatus: STATUSES.map((status) => ({ label: status, count: statusCount[status] || 0 })),
    byProduct: productNames
      .map((name) => ({ label: name, count: productStats.get(name)?.count || 0, converted: productStats.get(name)?.converted || 0 }))
      .sort((a, b) => b.count - a.count || b.converted - a.converted),
    byDay: result.byDay.map((d) => ({ date: d._id, count: d.count, converted: d.converted })),
    byTimeline: [...DEMO_TIMELINES, 'Not specified']
      .map((timeline) => ({ label: timeline, count: timelineCount[timeline] || 0 }))
      .filter((t) => t.label !== 'Not specified' || t.count),
    byPriority: [...PRIORITIES, '']
      .map((priority) => ({
        label: priority || 'Not set',
        count: priorityCount[priority]?.count || 0,
        converted: priorityCount[priority]?.converted || 0,
      }))
      .filter((p) => p.label !== 'Not set' || p.count),
    bySource: Object.entries(LEAD_SOURCES).map(([key, label]) => ({ label, count: sourceCount[key] || 0 })),
    byAssignee,
    byMember: result.byMember.map((m) => ({ label: m._id, count: m.count, premium: m.premium })),
    byLocation: result.byLocation.map((l) => ({ label: l.label.trim(), count: l.count })),
  });
}
