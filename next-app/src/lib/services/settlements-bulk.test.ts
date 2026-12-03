import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

function applyEnvFile(path: string) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

applyEnvFile(resolve(process.cwd(), ".env.local"));
applyEnvFile(resolve(process.cwd(), ".env"));

const { db } = await import("@/lib/db");
const { postSettlement, postSettlements, SettlementRowError } = await import("./settlements");
const { parseSettlementRows } = await import("@/lib/validation/settlement");

describe("parseSettlementRows", () => {
  const base = {
    companyId: randomUUID(),
    identifierId: randomUUID(),
    amount: 100,
    settlementDate: "2026-11-15",
    idempotencyKey: randomUUID(),
  };

  it("accepts a list of valid rows", () => {
    const secondId = randomUUID();
    const parsed = parseSettlementRows([base, { ...base, identifierId: secondId, amount: -25.5, idempotencyKey: randomUUID() }]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data).toHaveLength(2);
      expect(parsed.data[1]?.amount).toBe(-25.5);
    }
  });

  it("collects per-row errors and does not return a partial valid list for posting", () => {
    const badId = randomUUID();
    const parsed = parseSettlementRows([
      base,
      { ...base, identifierId: badId, amount: 0, idempotencyKey: randomUUID() },
      { ...base, identifierId: randomUUID(), amount: 1.234, idempotencyKey: randomUUID() },
    ]);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.message).toBe("Fix the highlighted amounts. Nothing was saved.");
      expect(parsed.fieldErrors[badId]?.[0]).toBe("Amount cannot be zero.");
      expect(Object.values(parsed.fieldErrors).flat().some((message) => message.includes("two decimal"))).toBe(true);
    }
  });

  it("rejects an empty list", () => {
    expect(parseSettlementRows([])).toMatchObject({ ok: false, message: "Enter at least one amount." });
  });
});

describe("postSettlements bulk vs individual and rollback", () => {
  const ids = {
    users: [] as string[],
    companies: [] as string[],
    agents: [] as string[],
    identifiers: [] as string[],
  };
  let actorId = "";

  async function cleanup() {
    const { users, companies, agents, identifiers } = ids;
    if (!users.length && !companies.length && !agents.length) return;
    await db.$transaction(async (tx) => {
      if (companies.length) {
        await tx.uplineEntry.deleteMany({ where: { companyId: { in: companies } } });
        await tx.ledgerEntry.deleteMany({ where: { companyId: { in: companies } } });
        await tx.settlement.deleteMany({ where: { companyId: { in: companies } } });
        if (identifiers.length) {
          await tx.identifierAgentAssignment.deleteMany({ where: { identifierId: { in: identifiers } } });
          await tx.agentIdentifier.deleteMany({ where: { id: { in: identifiers } } });
        }
        await tx.companyAgent.deleteMany({ where: { companyId: { in: companies } } });
        await tx.auditLog.deleteMany({ where: { OR: [{ companyId: { in: companies } }, { actorId: { in: users } }] } });
        await tx.company.deleteMany({ where: { id: { in: companies } } });
      }
      if (agents.length) await tx.agent.deleteMany({ where: { id: { in: agents } } });
      if (users.length) await tx.user.deleteMany({ where: { id: { in: users } } });
    }, { timeout: 30_000 });
    ids.users = [];
    ids.companies = [];
    ids.agents = [];
    ids.identifiers = [];
  }

  async function makeCompany(tag: string) {
    const suffix = randomUUID().slice(0, 8);
    const company = await db.company.create({
      data: { name: `E2E-BULK-${tag}-${suffix}`, normalizedName: `e2e-bulk-${tag}-${suffix}`, slug: `e2e-bulk-${tag}-${suffix}` },
    });
    ids.companies.push(company.id);
    const agents = [];
    for (const index of [1, 2]) {
      const agent = await db.agent.create({
        data: { name: `E2E-BULK-${tag}-AG${index}-${suffix}`, normalizedName: `e2e-bulk-${tag}-ag${index}-${suffix}` },
      });
      ids.agents.push(agent.id);
      await db.companyAgent.create({ data: { companyId: company.id, agentId: agent.id } });
      agents.push(agent);
    }
    const rates = ["15", "20"] as const;
    const identifiers = [];
    for (const [index, agent] of agents.entries()) {
      const ident = await db.agentIdentifier.create({
        data: {
          companyId: company.id,
          agentId: agent.id,
          value: `E2E-BULK-${tag}-ID${index + 1}-${suffix}`,
          normalizedValue: `e2e-bulk-${tag}-id${index + 1}-${suffix}`,
          type: "AGENT",
          percentageRate: rates[index],
        },
      });
      ids.identifiers.push(ident.id);
      await db.identifierAgentAssignment.create({
        data: { identifierId: ident.id, agentId: agent.id, splitPercentage: rates[index], position: 0, effectiveFrom: new Date("2020-01-01T00:00:00Z") },
      });
      identifiers.push(ident);
    }
    return { company, agents, identifiers };
  }

  function logicalId(value: string) {
    return value.match(/-ID(\d+)-/i)?.[0].replace(/-/g, "") ?? value;
  }

  async function snapshot(companyId: string) {
    const settlements = await db.settlement.findMany({ where: { companyId }, include: { identifier: { select: { value: true } } }, orderBy: { identifier: { value: "asc" } } });
    const entries = await db.ledgerEntry.findMany({
      where: { companyId, deletedAt: null },
      include: { lines: { orderBy: { sequence: "asc" } } },
      orderBy: [{ remarks: "asc" }, { entryDate: "asc" }],
    });
    const identifiers = await db.agentIdentifier.findMany({ where: { companyId }, orderBy: { value: "asc" } });
    const memberships = await db.companyAgent.findMany({ where: { companyId }, include: { agent: { select: { name: true } } }, orderBy: { agent: { name: "asc" } } });
    return {
      settlements: settlements.map((row) => ({
        identifier: logicalId(row.identifier.value),
        amount: row.amount.toString(),
        absoluteAmount: row.absoluteAmount.toString(),
        agentPercentage: row.agentPercentage.toString(),
        agentShare: row.agentShare.toString(),
        companyShare: row.companyShare.toString(),
        uplineShare: row.uplineShare.toString(),
        commission: row.commission.toString(),
        remarks: row.remarks,
        status: row.status,
      })),
      entries: entries.map((entry) => ({
        entryType: entry.entryType,
        remarks: entry.remarks?.replace(/E2E-BULK-[A-Z]+-ID(\d+)-[0-9a-f]{8}/gi, "E2E-BULK-X-ID$1") ?? null,
        lines: entry.lines.map((line) => ({
          accountType: line.accountType,
          coins: line.coins.toString(),
          rate: line.rate.toString(),
          cashValue: line.cashValue.toString(),
          credit: line.credit.toString(),
          debit: line.debit.toString(),
          openingBalance: line.openingBalance.toString(),
          closingBalance: line.closingBalance.toString(),
          sequence: line.sequence,
        })),
      })),
      identifiers: identifiers.map((row) => ({ id: logicalId(row.value), balance: row.currentBalance.toString() })),
      memberships: memberships.map((row) => ({ agent: row.agent.name.replace(/E2E-BULK-[A-Z]+-/, "E2E-BULK-X-").replace(/-[0-9a-f]{8}$/i, ""), balance: row.currentBalance.toString() })),
    };
  }

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; load next-app/.env.local before running this test.");
    const user = await db.user.create({
      data: {
        username: `E2E-BULK-${randomUUID().slice(0, 8)}`,
        normalizedUsername: `e2e-bulk-${randomUUID()}`,
        displayName: "E2E-BULK-USER",
        passwordHash: "unusable-test-hash",
      },
    });
    ids.users.push(user.id);
    actorId = user.id;
  }, 30_000);

  afterAll(async () => {
    await cleanup();
    await db.$disconnect();
  }, 30_000);

  it("matches individual posts and rolls back when one row is invalid", async () => {
    const individual = await makeCompany("A");
    const bulk = await makeCompany("B");
    const rollback = await makeCompany("C");
    const day = new Date("2026-11-15T00:00:00.000Z");
    const amounts = [1000, -250] as const;
    const context = { actorId, requestId: randomUUID() };

    for (const [index, amount] of amounts.entries()) {
      await postSettlement({
        companyId: individual.company.id,
        identifierId: individual.identifiers[index]!.id,
        amount,
        settlementDate: day,
        idempotencyKey: randomUUID(),
        ...context,
        requestId: randomUUID(),
      });
    }

    await postSettlements(amounts.map((amount, index) => ({
      companyId: bulk.company.id,
      identifierId: bulk.identifiers[index]!.id,
      amount,
      settlementDate: day,
      idempotencyKey: randomUUID(),
      ...context,
      requestId: randomUUID(),
    })));

    expect(await snapshot(bulk.company.id)).toEqual(await snapshot(individual.company.id));

    const before = {
      settlements: await db.settlement.count({ where: { companyId: rollback.company.id } }),
      ledger: await db.ledgerEntry.count({ where: { companyId: rollback.company.id } }),
      identifiers: (await db.agentIdentifier.findMany({ where: { companyId: rollback.company.id }, orderBy: { value: "asc" } })).map((row) => row.currentBalance.toString()),
      memberships: (await db.companyAgent.findMany({ where: { companyId: rollback.company.id }, orderBy: { agentId: "asc" } })).map((row) => row.currentBalance.toString()),
    };

    await expect(postSettlements([
      { companyId: rollback.company.id, identifierId: rollback.identifiers[0]!.id, amount: 100, settlementDate: day, idempotencyKey: randomUUID(), ...context, requestId: randomUUID() },
      { companyId: rollback.company.id, identifierId: rollback.identifiers[1]!.id, amount: 0, settlementDate: day, idempotencyKey: randomUUID(), ...context, requestId: randomUUID() },
    ])).rejects.toMatchObject({ name: "SettlementRowError", identifierId: rollback.identifiers[1]!.id, message: "Settlement amount cannot be zero." });

    expect(SettlementRowError).toBeTypeOf("function");
    expect(await db.settlement.count({ where: { companyId: rollback.company.id } })).toBe(before.settlements);
    expect(await db.ledgerEntry.count({ where: { companyId: rollback.company.id } })).toBe(before.ledger);
    expect((await db.agentIdentifier.findMany({ where: { companyId: rollback.company.id }, orderBy: { value: "asc" } })).map((row) => row.currentBalance.toString())).toEqual(before.identifiers);
    expect((await db.companyAgent.findMany({ where: { companyId: rollback.company.id }, orderBy: { agentId: "asc" } })).map((row) => row.currentBalance.toString())).toEqual(before.memberships);

    const missingId = randomUUID();
    await expect(postSettlements([
      { companyId: rollback.company.id, identifierId: rollback.identifiers[0]!.id, amount: 75, settlementDate: day, idempotencyKey: randomUUID(), ...context, requestId: randomUUID() },
      { companyId: rollback.company.id, identifierId: missingId, amount: 50, settlementDate: day, idempotencyKey: randomUUID(), ...context, requestId: randomUUID() },
    ])).rejects.toMatchObject({ name: "SettlementRowError", identifierId: missingId, message: "The selected ID is unavailable." });

    expect(await db.settlement.count({ where: { companyId: rollback.company.id } })).toBe(before.settlements);
    expect(await db.ledgerEntry.count({ where: { companyId: rollback.company.id } })).toBe(before.ledger);
    expect((await db.agentIdentifier.findMany({ where: { companyId: rollback.company.id }, orderBy: { value: "asc" } })).map((row) => row.currentBalance.toString())).toEqual(before.identifiers);
  }, 60_000);
});
