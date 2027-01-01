import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, authContext, can, hasPermission, orgIdOf, requireAuth } from '../auth.js';
import { prisma } from '../db.js';
import { ACTIVITY_TYPES, LEAD_STATUSES, STATUS_LABELS, syncNextFollowUp, type LeadStatus } from '../lib/crm.js';
import { HttpError, notFound } from '../lib/errors.js';
import type { FormField } from '../lib/fields.js';
import { addDays, dayKey, startOfDay } from '../lib/stats.js';

const blank = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' || v === null ? undefined : v), schema.optional());
const id = z.string().min(1).max(64);
const idParam = z.object({ id });

export const leadListSchema = z
  .object({
    status: blank(z.enum(LEAD_STATUSES)),
    assignee: blank(z.string().max(64)), // me | none | <userId>
    formId: blank(id),
    source: blank(z.string().max(200)),
    from: blank(z.iso.datetime({ offset: true })),
    to: blank(z.iso.datetime({ offset: true })),
    q: blank(z.string().trim().max(100)),
    followUp: blank(z.enum(['overdue', 'today', 'upcoming', 'none'])),
    sort: z.enum(['createdAt', 'nextFollowUpAt', 'statusChangedAt', 'leadName', 'status']).default('createdAt'),
    dir: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().refine((n) => [10, 25, 50, 100].includes(n), 'Page size must be 10, 25, 50 or 100').default(25),
  })
  .superRefine((q, ctx) => {
    if (q.from && q.to && new Date(q.from) > new Date(q.to)) ctx.addIssue({ code: 'custom', path: ['to'], message: '"To" date must be after "From" date' });
  });
export type LeadListQuery = z.infer<typeof leadListSchema>;

function todayBounds() {
  const today = dayKey(new Date());
  return { start: startOfDay(today), end: startOfDay(addDays(today, 1)) };
}

/** Where-clause for the lead list. `omitStatus` builds the base for the per-status counts. */
export function leadWhere(orgId: string, userId: string, q: LeadListQuery, omitStatus = false): Prisma.SubmissionWhereInput {
  const and: Prisma.SubmissionWhereInput[] = [{ form: { orgId } }];
  if (q.status && !omitStatus) and.push({ status: q.status });
  if (q.assignee === 'me') and.push({ assigneeId: userId });
  else if (q.assignee === 'none') and.push({ assigneeId: null });
  else if (q.assignee) and.push({ assigneeId: q.assignee });
  if (q.formId) and.push({ formId: q.formId });
  if (q.source) and.push({ source: q.source });
  if (q.from) and.push({ createdAt: { gte: new Date(q.from) } });
  if (q.to) and.push({ createdAt: { lte: new Date(q.to) } });
  if (q.followUp) {
    const now = new Date();
    const { start, end } = todayBounds();
    if (q.followUp === 'overdue') and.push({ nextFollowUpAt: { lt: now } });
    else if (q.followUp === 'today') and.push({ nextFollowUpAt: { gte: start, lt: end } });
    else if (q.followUp === 'upcoming') and.push({ nextFollowUpAt: { gte: now } });
    else and.push({ nextFollowUpAt: null });
  }
  if (q.q) {
    const digits = q.q.replace(/\D/g, '');
    and.push({
      OR: [
        { leadName: { contains: q.q } },
        { leadEmail: { contains: q.q.toLowerCase() } },
        ...(digits.length >= 3 ? [{ leadPhone: { contains: digits.length > 10 ? digits.slice(-10) : digits } }] : []),
        { data: { contains: q.q } },
      ],
    });
  }
  return { AND: and };
}

function leadOrder(q: LeadListQuery): Prisma.SubmissionOrderByWithRelationInput[] {
  const tie: Prisma.SubmissionOrderByWithRelationInput = { createdAt: 'desc' };
  switch (q.sort) {
    case 'nextFollowUpAt':
      return [{ nextFollowUpAt: { sort: q.dir, nulls: 'last' } }, tie];
    case 'statusChangedAt':
      return [{ statusChangedAt: { sort: q.dir, nulls: 'last' } }, tie];
    case 'leadName':
      return [{ leadName: { sort: q.dir, nulls: 'last' } }, tie];
    case 'status':
      return [{ status: q.dir }, tie];
    default:
      return [{ createdAt: q.dir }];
  }
}

const listInclude = {
  form: { select: { name: true } },
  assignee: { select: { id: true, name: true, email: true } },
} as const;
type ListRow = Prisma.SubmissionGetPayload<{ include: typeof listInclude }>;

export function toLeadItem(s: ListRow) {
  return {
    id: s.id,
    formId: s.formId,
    formName: s.form.name,
    name: s.leadName,
    email: s.leadEmail,
    phone: s.leadPhone,
    status: s.status as LeadStatus,
    assignee: s.assignee,
    source: s.source ?? 'Direct',
    campaign: s.utmCampaign,
    contactId: s.contactId,
    createdAt: s.createdAt,
    statusChangedAt: s.statusChangedAt,
    convertedAt: s.convertedAt,
    nextFollowUpAt: s.nextFollowUpAt,
  };
}

export async function queryLeads(orgId: string, userId: string, q: LeadListQuery, all = false) {
  const where = leadWhere(orgId, userId, q);
  if (all) {
    const rows = await prisma.submission.findMany({ where, include: listInclude, orderBy: leadOrder(q), take: 50_000 });
    return { items: rows.map(toLeadItem), total: rows.length };
  }
  const [total, rows, grouped] = await Promise.all([
    prisma.submission.count({ where }),
    prisma.submission.findMany({ where, include: listInclude, orderBy: leadOrder(q), skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.submission.groupBy({ by: ['status'], where: leadWhere(orgId, userId, q, true), _count: { _all: true } }),
  ]);
  const counts = Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0])) as Record<LeadStatus, number>;
  for (const g of grouped) if (g.status in counts) counts[g.status as LeadStatus] = g._count._all;
  return { items: rows.map(toLeadItem), total, counts };
}

async function loadLead(req: FastifyRequest, leadId: string) {
  const lead = await prisma.submission.findFirst({
    where: { id: leadId, form: { orgId: orgIdOf(req) } },
    include: { form: { select: { id: true, name: true, fields: true } }, assignee: { select: { id: true, name: true, email: true } } },
  });
  if (!lead) throw notFound('Lead');
  return lead;
}

/** The user must be a member of the active company to own leads or follow-ups. */
async function assertMember(orgId: string, userId: string) {
  const m = await prisma.membership.findFirst({ where: { orgId, userId }, include: { user: { select: { id: true, name: true, email: true } } } });
  if (!m) throw new HttpError(400, 'That person is not a member of this company');
  return m.user;
}

/** Assigning to yourself needs leads.manage; assigning to anyone else needs leads.assign. */
function checkAssign(req: FastifyRequest, assigneeId: string | null) {
  const me = authContext(req).user.id;
  if (assigneeId === me) return;
  if (!hasPermission(req, 'leads.assign')) {
    throw new HttpError(403, 'Your role doesn\'t allow this. It needs the "Assign leads to team members" permission.');
  }
}

function actorName(req: FastifyRequest) {
  const u = authContext(req).user;
  return { userId: u.id, userName: u.name || u.email };
}

const changeShape = {
  status: z.enum(LEAD_STATUSES).optional(),
  assigneeId: z.string().min(1).max(64).nullable().optional(),
};
const hasChange = (b: { status?: unknown; assigneeId?: unknown }) => b.status !== undefined || b.assigneeId !== undefined;
const patchSchema = z.object(changeShape).strict().refine(hasChange, 'Nothing to change');
const bulkSchema = z
  .object({ ids: z.array(id).min(1).max(500), ...changeShape })
  .strict()
  .refine(hasChange, 'Nothing to change');

/** Applies a status and/or assignee change to many leads, with timeline entries. Returns how many changed. */
async function applyChanges(req: FastifyRequest, leadIds: string[], body: z.infer<typeof patchSchema>) {
  const orgId = orgIdOf(req);
  const who = actorName(req);
  let assignee: { id: string; name: string; email: string } | null = null;
  if (body.assigneeId !== undefined) {
    checkAssign(req, body.assigneeId);
    if (body.assigneeId) assignee = await assertMember(orgId, body.assigneeId);
  }
  const leads = await prisma.submission.findMany({ where: { id: { in: leadIds }, form: { orgId } }, select: { id: true, status: true, assigneeId: true, convertedAt: true } });
  const now = new Date();
  let changed = 0;
  for (const l of leads) {
    const data: Prisma.SubmissionUpdateInput = {};
    const acts: Prisma.LeadActivityCreateManyInput[] = [];
    if (body.status && body.status !== l.status) {
      data.status = body.status;
      data.statusChangedAt = now;
      data.convertedAt = body.status === 'converted' ? (l.convertedAt ?? now) : null;
      acts.push({
        orgId,
        submissionId: l.id,
        ...who,
        type: 'status',
        body: `Status changed from ${STATUS_LABELS[l.status as LeadStatus] ?? l.status} to ${STATUS_LABELS[body.status]}`,
        meta: JSON.stringify({ from: l.status, to: body.status }),
      });
    }
    if (body.assigneeId !== undefined && body.assigneeId !== l.assigneeId) {
      data.assignee = body.assigneeId ? { connect: { id: body.assigneeId } } : { disconnect: true };
      acts.push({
        orgId,
        submissionId: l.id,
        ...who,
        type: 'assigned',
        body: assignee ? `Assigned to ${assignee.name || assignee.email}` : 'Unassigned',
        meta: JSON.stringify({ from: l.assigneeId, to: body.assigneeId }),
      });
    }
    if (!acts.length) continue;
    await prisma.$transaction([prisma.submission.update({ where: { id: l.id }, data }), prisma.leadActivity.createMany({ data: acts })]);
    changed++;
  }
  return { changed, found: leads.length, assignee };
}

export const leadRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);

  app.get('/', { preHandler: can('responses.view') }, async (req) => {
    const q = leadListSchema.parse(req.query);
    const res = await queryLeads(orgIdOf(req), authContext(req).user.id, q);
    return { ...res, page: q.page, pageSize: q.pageSize };
  });

  /** Team members leads can be assigned to. */
  app.get('/assignees', { preHandler: can('responses.view') }, async (req) => {
    const members = await prisma.membership.findMany({
      where: { orgId: orgIdOf(req), user: { status: 'active' } },
      include: { user: { select: { id: true, name: true, email: true } }, role: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return members.map((m) => ({ ...m.user, role: m.role.name }));
  });

  app.get('/:id', { preHandler: can('responses.view') }, async (req) => {
    const { id: leadId } = idParam.parse(req.params);
    const lead = await loadLead(req, leadId);
    const [activities, followUps, contact] = await Promise.all([
      prisma.leadActivity.findMany({ where: { submissionId: lead.id }, orderBy: { createdAt: 'desc' }, take: 300 }),
      prisma.followUp.findMany({ where: { submissionId: lead.id }, orderBy: [{ doneAt: { sort: 'asc', nulls: 'first' } }, { dueAt: 'asc' }] }),
      lead.contactId
        ? prisma.contact.findUnique({
            where: { id: lead.contactId },
            include: {
              submissions: {
                where: { id: { not: lead.id } },
                select: { id: true, status: true, createdAt: true, form: { select: { name: true } } },
                orderBy: { createdAt: 'desc' },
                take: 50,
              },
            },
          })
        : null,
    ]);
    const userIds = [...new Set(followUps.flatMap((f) => [f.assigneeId, f.doneById]).filter((x): x is string => !!x))];
    const users = new Map((await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } })).map((u) => [u.id, u]));
    return {
      ...toLeadItem({ ...lead, form: { name: lead.form.name } }),
      data: JSON.parse(lead.data) as Record<string, unknown>,
      fields: JSON.parse(lead.form.fields) as FormField[],
      meta: JSON.parse(lead.meta) as Record<string, string>,
      originHost: lead.originHost,
      contact: contact
        ? {
            id: contact.id,
            name: contact.name,
            email: contact.email,
            phone: contact.phone,
            otherLeads: contact.submissions.map((s) => ({ id: s.id, status: s.status, createdAt: s.createdAt, formName: s.form.name })),
          }
        : null,
      activities: activities.map((a) => ({ ...a, meta: JSON.parse(a.meta) as Record<string, unknown> })),
      followUps: followUps.map((f) => ({
        id: f.id,
        dueAt: f.dueAt,
        note: f.note,
        doneAt: f.doneAt,
        assignee: f.assigneeId ? (users.get(f.assigneeId) ?? null) : null,
        doneBy: f.doneById ? (users.get(f.doneById) ?? null) : null,
        createdAt: f.createdAt,
      })),
    };
  });

  app.patch('/:id', { preHandler: can('leads.manage') }, async (req) => {
    const { id: leadId } = idParam.parse(req.params);
    const body = patchSchema.parse(req.body ?? {});
    const lead = await loadLead(req, leadId);
    const res = await applyChanges(req, [lead.id], body);
    if (res.changed) {
      await audit(req, body.status ? 'lead.status_changed' : 'lead.assigned', {
        targetType: 'lead',
        targetId: lead.id,
        meta: {
          lead: lead.leadName || lead.leadEmail || lead.leadPhone || lead.id,
          form: lead.form.name,
          ...(body.status ? { from: lead.status, to: body.status } : {}),
          ...(body.assigneeId !== undefined ? { assignee: res.assignee?.email ?? null } : {}),
        },
      });
    }
    return { ok: true, changed: res.changed };
  });

  app.post('/bulk', { preHandler: can('leads.manage') }, async (req) => {
    const body = bulkSchema.parse(req.body ?? {});
    const { ids, ...change } = body;
    const res = await applyChanges(req, ids, change);
    await audit(req, 'leads.bulk_updated', {
      meta: { count: res.changed, ...(change.status ? { status: change.status } : {}), ...(change.assigneeId !== undefined ? { assignee: res.assignee?.email ?? null } : {}) },
    });
    return { changed: res.changed };
  });

  app.post('/:id/activities', { preHandler: can('leads.manage') }, async (req, reply) => {
    const { id: leadId } = idParam.parse(req.params);
    const body = z.object({ type: z.enum(ACTIVITY_TYPES), body: z.string().trim().min(1, 'Write something').max(5000) }).strict().parse(req.body ?? {});
    const lead = await loadLead(req, leadId);
    const act = await prisma.leadActivity.create({ data: { orgId: orgIdOf(req), submissionId: lead.id, ...actorName(req), type: body.type, body: body.body } });
    await audit(req, 'lead.note_added', { targetType: 'lead', targetId: lead.id, meta: { type: body.type, form: lead.form.name } });
    return reply.status(201).send({ ...act, meta: {} });
  });

  app.post('/:id/follow-ups', { preHandler: can('leads.manage') }, async (req, reply) => {
    const { id: leadId } = idParam.parse(req.params);
    const body = z
      .object({
        dueAt: z.iso.datetime({ offset: true }),
        note: z.string().trim().max(1000).default(''),
        assigneeId: z.string().min(1).max(64).nullable().optional(),
      })
      .strict()
      .parse(req.body ?? {});
    const lead = await loadLead(req, leadId);
    const orgId = orgIdOf(req);
    const me = authContext(req).user;
    // Default owner: the lead's assignee, else whoever schedules it.
    const assigneeId = body.assigneeId === undefined ? (lead.assigneeId ?? me.id) : body.assigneeId;
    if (assigneeId && body.assigneeId !== undefined) {
      checkAssign(req, assigneeId);
      await assertMember(orgId, assigneeId);
    }
    const due = new Date(body.dueAt);
    const fu = await prisma.followUp.create({ data: { orgId, submissionId: lead.id, dueAt: due, note: body.note, assigneeId, createdById: me.id } });
    await prisma.leadActivity.create({
      data: {
        orgId,
        submissionId: lead.id,
        ...actorName(req),
        type: 'followup_added',
        body: `Follow-up scheduled${body.note ? `: ${body.note}` : ''}`,
        meta: JSON.stringify({ followUpId: fu.id, dueAt: due.toISOString() }),
      },
    });
    await syncNextFollowUp(lead.id);
    await audit(req, 'followup.created', { targetType: 'lead', targetId: lead.id, meta: { dueAt: due.toISOString(), form: lead.form.name } });
    return reply.status(201).send(fu);
  });
};

const followUpListSchema = z.object({
  scope: z.enum(['mine', 'all']).default('mine'),
  when: z.enum(['overdue', 'today', 'upcoming', 'open', 'done']).default('open'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export const followUpRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);

  /** Counts for the sidebar badge: my overdue and due-today follow-ups. */
  app.get('/summary', async (req) => {
    if (!hasPermission(req, 'responses.view')) return { overdue: 0, today: 0 };
    const orgId = orgIdOf(req);
    const me = authContext(req).user.id;
    const now = new Date();
    const { start, end } = todayBounds();
    const base = { orgId, assigneeId: me, doneAt: null };
    const [overdue, today] = await Promise.all([
      prisma.followUp.count({ where: { ...base, dueAt: { lt: now } } }),
      prisma.followUp.count({ where: { ...base, dueAt: { gte: now < start ? start : now, lt: end } } }),
    ]);
    return { overdue, today };
  });

  app.get('/', { preHandler: can('responses.view') }, async (req) => {
    const q = followUpListSchema.parse(req.query);
    const orgId = orgIdOf(req);
    const me = authContext(req).user.id;
    const now = new Date();
    const { start, end } = todayBounds();
    const where: Prisma.FollowUpWhereInput = { orgId, ...(q.scope === 'mine' ? { assigneeId: me } : {}) };
    if (q.when === 'done') where.doneAt = { not: null };
    else {
      where.doneAt = null;
      if (q.when === 'overdue') where.dueAt = { lt: now };
      else if (q.when === 'today') where.dueAt = { gte: start, lt: end };
      else if (q.when === 'upcoming') where.dueAt = { gte: now };
    }
    const [total, rows] = await Promise.all([
      prisma.followUp.count({ where }),
      prisma.followUp.findMany({
        where,
        include: { submission: { select: { id: true, leadName: true, leadEmail: true, leadPhone: true, status: true, form: { select: { name: true } } } } },
        orderBy: q.when === 'done' ? { doneAt: 'desc' } : { dueAt: 'asc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
    ]);
    const ids = [...new Set(rows.map((r) => r.assigneeId).filter((x): x is string => !!x))];
    const users = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } })).map((u) => [u.id, u]));
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({
        id: r.id,
        dueAt: r.dueAt,
        note: r.note,
        doneAt: r.doneAt,
        assignee: r.assigneeId ? (users.get(r.assigneeId) ?? null) : null,
        lead: {
          id: r.submission.id,
          name: r.submission.leadName,
          email: r.submission.leadEmail,
          phone: r.submission.leadPhone,
          status: r.submission.status,
          formName: r.submission.form.name,
        },
      })),
    };
  });

  app.patch('/:id', { preHandler: can('leads.manage') }, async (req) => {
    const { id: fuId } = idParam.parse(req.params);
    const body = z
      .object({ done: z.boolean().optional(), dueAt: z.iso.datetime({ offset: true }).optional(), note: z.string().trim().max(1000).optional() })
      .strict()
      .parse(req.body ?? {});
    const orgId = orgIdOf(req);
    const fu = await prisma.followUp.findFirst({ where: { id: fuId, orgId } });
    if (!fu) throw notFound('Follow-up');
    const me = authContext(req).user.id;
    const data: Prisma.FollowUpUpdateInput = {};
    if (body.done !== undefined) {
      data.doneAt = body.done ? (fu.doneAt ?? new Date()) : null;
      data.doneById = body.done ? (fu.doneById ?? me) : null;
    }
    if (body.dueAt) {
      data.dueAt = new Date(body.dueAt);
      data.remindedAt = null;
    }
    if (body.note !== undefined) data.note = body.note;
    const updated = await prisma.followUp.update({ where: { id: fu.id }, data });
    if (body.done === true && !fu.doneAt) {
      await prisma.leadActivity.create({
        data: { orgId, submissionId: fu.submissionId, ...actorName(req), type: 'followup_done', body: `Follow-up completed${fu.note ? `: ${fu.note}` : ''}`, meta: JSON.stringify({ followUpId: fu.id }) },
      });
    }
    await syncNextFollowUp(fu.submissionId);
    await audit(req, body.done === true ? 'followup.completed' : 'followup.updated', { targetType: 'lead', targetId: fu.submissionId });
    return updated;
  });

  app.delete('/:id', { preHandler: can('leads.manage') }, async (req, reply) => {
    const { id: fuId } = idParam.parse(req.params);
    const fu = await prisma.followUp.findFirst({ where: { id: fuId, orgId: orgIdOf(req) } });
    if (!fu) throw notFound('Follow-up');
    await prisma.followUp.delete({ where: { id: fu.id } });
    await syncNextFollowUp(fu.submissionId);
    await audit(req, 'followup.deleted', { targetType: 'lead', targetId: fu.submissionId });
    return reply.status(204).send();
  });
};

export const contactRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);

  app.get('/', { preHandler: can('responses.view') }, async (req) => {
    const q = z
      .object({
        q: blank(z.string().trim().max(100)),
        sort: z.enum(['updatedAt', 'name', 'createdAt']).default('updatedAt'),
        dir: z.enum(['asc', 'desc']).default('desc'),
        page: z.coerce.number().int().min(1).max(100_000).default(1),
        pageSize: z.coerce.number().int().refine((n) => [10, 25, 50, 100].includes(n)).default(25),
      })
      .parse(req.query);
    const orgId = orgIdOf(req);
    const digits = q.q?.replace(/\D/g, '') ?? '';
    const where: Prisma.ContactWhereInput = {
      orgId,
      ...(q.q
        ? {
            OR: [
              { name: { contains: q.q } },
              { email: { contains: q.q.toLowerCase() } },
              ...(digits.length >= 3 ? [{ phone: { contains: digits.length > 10 ? digits.slice(-10) : digits } }] : []),
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.contact.count({ where }),
      prisma.contact.findMany({
        where,
        orderBy: [{ [q.sort]: q.dir }, { id: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: {
          _count: { select: { submissions: true } },
          submissions: { select: { status: true, createdAt: true, form: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 1 },
        },
      }),
    ]);
    const ids = rows.map((r) => r.id);
    const converted = await prisma.submission.groupBy({ by: ['contactId'], where: { contactId: { in: ids }, status: 'converted' }, _count: { _all: true } });
    const convMap = new Map(converted.map((c) => [c.contactId, c._count._all]));
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        phone: r.phone,
        leads: r._count.submissions,
        converted: convMap.get(r.id) ?? 0,
        lastStatus: r.submissions[0]?.status ?? null,
        lastForm: r.submissions[0]?.form.name ?? null,
        lastLeadAt: r.submissions[0]?.createdAt ?? null,
        createdAt: r.createdAt,
      })),
    };
  });

  app.get('/:id', { preHandler: can('responses.view') }, async (req) => {
    const { id: contactId } = idParam.parse(req.params);
    const orgId = orgIdOf(req);
    const c = await prisma.contact.findFirst({ where: { id: contactId, orgId } });
    if (!c) throw notFound('Customer');
    const leads = await prisma.submission.findMany({ where: { contactId: c.id, form: { orgId } }, include: listInclude, orderBy: { createdAt: 'desc' }, take: 200 });
    const activities = await prisma.leadActivity.findMany({
      where: { submissionId: { in: leads.map((l) => l.id) } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return { ...c, leads: leads.map(toLeadItem), activities: activities.map((a) => ({ ...a, meta: JSON.parse(a.meta) as Record<string, unknown> })) };
  });
};
