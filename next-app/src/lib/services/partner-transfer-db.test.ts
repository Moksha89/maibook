import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { partnerBalanceDue, partnerEntryShare, partnerRunningBalances } from "./partner-entries";

const PG_BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/17/bin";
const NEXT_APP = join(process.cwd());
const PRISMA = join(NEXT_APP, "node_modules/.bin/prisma");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("could not allocate a port"));
        return;
      }
      const port = address.port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on("error", reject);
  });
}

describe("owner_entries transfer direction check", () => {
  let workdir = "";
  let port = 0;
  let url = "";
  let prisma: PrismaClient | null = null;
  let started = false;

  beforeAll(async () => {
    workdir = mkdtempSync(join(tmpdir(), "maibook-xfer-pg-"));
    const dataDir = join(workdir, "data");
    port = await freePort();
    execFileSync(
      join(PG_BIN, "initdb"),
      ["-D", dataDir, "--auth=trust", "--no-sync", "-U", "box", "--locale=C"],
      { stdio: "pipe" },
    );
    execFileSync(join(PG_BIN, "pg_ctl"), [
      "-D",
      dataDir,
      "-l",
      join(workdir, "log"),
      "-o",
      `-p ${port} -k ${workdir} -c listen_addresses=127.0.0.1`,
      "-w",
      "start",
    ], { stdio: "pipe" });
    started = true;
    execFileSync(join(PG_BIN, "createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", "box", "maibook_xfer_test"], {
      stdio: "pipe",
    });
    url = `postgresql://box@127.0.0.1:${port}/maibook_xfer_test`;
    execFileSync(PRISMA, ["migrate", "deploy"], {
      cwd: NEXT_APP,
      env: { ...process.env, DATABASE_URL: url },
      encoding: "utf8",
      stdio: "pipe",
    });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await prisma.$connect();
  }, 60_000);

  afterAll(async () => {
    if (prisma) await prisma.$disconnect().catch(() => undefined);
    if (started) {
      try {
        execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-m", "fast", "stop"], { stdio: "pipe" });
      } catch {
        // already stopped
      }
    }
    if (workdir) rmSync(workdir, { recursive: true, force: true });
  }, 30_000);

  it("applies all migrations and stores inbound and outbound partner transfers", async () => {
    if (!prisma) throw new Error("prisma not connected");

    const partnerA = await prisma.owner.create({
      data: { name: "Partner A", normalizedName: "partner a" },
    });
    const partnerB = await prisma.owner.create({
      data: { name: "Partner B", normalizedName: "partner b" },
    });

    const paid = await prisma.ownerEntry.create({
      data: {
        ownerId: partnerA.id,
        entryDate: new Date("2026-11-30"),
        direction: "PAID",
        amount: new Prisma.Decimal(10),
      },
    });
    const received = await prisma.ownerEntry.create({
      data: {
        ownerId: partnerA.id,
        entryDate: new Date("2026-11-30"),
        direction: "RECEIVED",
        amount: new Prisma.Decimal(5),
      },
    });
    expect(paid.direction).toBe("PAID");
    expect(received.direction).toBe("RECEIVED");

    const outboundGroup = randomUUID();
    const inboundGroup = randomUUID();

    const [outFromA, outToB] = await prisma.$transaction([
      prisma.ownerEntry.create({
        data: {
          ownerId: partnerA.id,
          companyId: null,
          entryDate: new Date("2026-11-30"),
          direction: "TRANSFER_OUT",
          amount: new Prisma.Decimal(1),
          remarks: "E2E-TEST-OUT",
          groupId: outboundGroup,
        },
      }),
      prisma.ownerEntry.create({
        data: {
          ownerId: partnerB.id,
          companyId: null,
          entryDate: new Date("2026-11-30"),
          direction: "TRANSFER_IN",
          amount: new Prisma.Decimal(1),
          remarks: "E2E-TEST-OUT",
          groupId: outboundGroup,
        },
      }),
    ]);

    const [inToA, inFromB] = await prisma.$transaction([
      prisma.ownerEntry.create({
        data: {
          ownerId: partnerA.id,
          companyId: null,
          entryDate: new Date("2026-11-30"),
          direction: "TRANSFER_IN",
          amount: new Prisma.Decimal(2),
          remarks: "E2E-TEST-IN",
          groupId: inboundGroup,
        },
      }),
      prisma.ownerEntry.create({
        data: {
          ownerId: partnerB.id,
          companyId: null,
          entryDate: new Date("2026-11-30"),
          direction: "TRANSFER_OUT",
          amount: new Prisma.Decimal(2),
          remarks: "E2E-TEST-IN",
          groupId: inboundGroup,
        },
      }),
    ]);

    const aRows = await prisma.ownerEntry.findMany({
      where: { ownerId: partnerA.id, remarks: { startsWith: "E2E-TEST-" } },
      orderBy: { remarks: "asc" },
    });
    const bRows = await prisma.ownerEntry.findMany({
      where: { ownerId: partnerB.id, remarks: { startsWith: "E2E-TEST-" } },
      orderBy: { remarks: "asc" },
    });

    expect(aRows.map((row) => [row.direction, row.remarks, Number(row.amount)])).toEqual([
      ["TRANSFER_IN", "E2E-TEST-IN", 2],
      ["TRANSFER_OUT", "E2E-TEST-OUT", 1],
    ]);
    expect(bRows.map((row) => [row.direction, row.remarks, Number(row.amount)])).toEqual([
      ["TRANSFER_OUT", "E2E-TEST-IN", 2],
      ["TRANSFER_IN", "E2E-TEST-OUT", 1],
    ]);
    expect(outFromA.groupId).toBe(outToB.groupId);
    expect(inToA.groupId).toBe(inFromB.groupId);

    await expect(
      prisma.ownerEntry.create({
        data: {
          ownerId: partnerA.id,
          entryDate: new Date("2026-11-30"),
          direction: "TRANSFER",
          amount: new Prisma.Decimal(3),
        },
      }),
    ).rejects.toThrow(/23514|owner_entries_direction_check/);

    // Signs are computed at read time: outbound is minus for the sender, inbound is plus for the receiver.
    // Paid 10 and Received 5 on A keep their existing signs.
    expect(partnerEntryShare("PAID", 10)).toBe(10);
    expect(partnerEntryShare("RECEIVED", 5)).toBe(-5);
    expect(partnerEntryShare("TRANSFER_OUT", 1)).toBe(-1);
    expect(partnerEntryShare("TRANSFER_IN", 2)).toBe(2);
    expect(partnerEntryShare("TRANSFER_IN", 1)).toBe(1);
    expect(partnerEntryShare("TRANSFER_OUT", 2)).toBe(-2);

    const aPayments = aRows.map((row) => ({ direction: row.direction, amount: Number(row.amount) }));
    const bPayments = bRows.map((row) => ({ direction: row.direction, amount: Number(row.amount) }));
    const aPaidReceived = [
      { direction: "PAID", amount: 10 },
      { direction: "RECEIVED", amount: 5 },
    ];
    expect(partnerBalanceDue(0, [...aPaidReceived, ...aPayments])).toBe(6);
    expect(partnerBalanceDue(0, bPayments)).toBe(-1);

    const aHistory = partnerRunningBalances([
      { id: "paid", ownerShare: partnerEntryShare("PAID", 10) },
      { id: "received", ownerShare: partnerEntryShare("RECEIVED", 5) },
      { id: "out", ownerShare: partnerEntryShare("TRANSFER_OUT", 1) },
      { id: "in", ownerShare: partnerEntryShare("TRANSFER_IN", 2) },
    ]);
    const bHistory = partnerRunningBalances([
      { id: "in", ownerShare: partnerEntryShare("TRANSFER_IN", 1) },
      { id: "out", ownerShare: partnerEntryShare("TRANSFER_OUT", 2) },
    ]);
    expect(aHistory.map((row) => row.balance)).toEqual([10, 5, 4, 6]);
    expect(bHistory.map((row) => row.balance)).toEqual([1, -1]);
    expect(aHistory.find((row) => row.id === "out")?.ownerShare).toBe(-1);
    expect(aHistory.find((row) => row.id === "in")?.ownerShare).toBe(2);
    expect(bHistory.find((row) => row.id === "in")?.ownerShare).toBe(1);
    expect(bHistory.find((row) => row.id === "out")?.ownerShare).toBe(-2);
  }, 60_000);
});
