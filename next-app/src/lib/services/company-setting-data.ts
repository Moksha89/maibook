import "server-only";

import { db } from "@/lib/db";
import { dayStamp } from "@/lib/format";
import { commissionCell, formatAgentShareNames, multiSubAgentShares } from "@/lib/services/identifier-agent-assignment";
import { selfAgentIdCell, settingAmount, settingBalanceSides, settingDate, type SettingReport } from "@/lib/services/company-setting-report";
import { settlementAgentLines } from "@/lib/services/settlement-agent-lines";
import { settlementRemark } from "@/lib/services/settlement-remarks";

const num = (value: { toString(): string }) => Number(value.toString());

/** Company overall ("Settling") report data: agent, upline and partner balances split by sign, plus posted settlement rows. */
export async function loadCompanySettingReport(companyId: string, company: { name: string; companyType?: string | null }): Promise<SettingReport> {
  const isSelf = company.companyType === "SELF";
  const [agents, uplines, partners, settlements] = await Promise.all([
    db.companyAgent.findMany({ where: { companyId, removedAt: null, agent: { deletedAt: null } }, select: { currentBalance: true, agent: { select: { name: true } } } }),
    db.upline.findMany({ where: { companyId, deletedAt: null }, select: { name: true, currentBalance: true } }),
    db.shareholder.findMany({ where: { companyId, deletedAt: null }, select: { name: true, currentBalance: true } }),
    db.settlement.findMany({
      where: { companyId, status: "POSTED" },
      select: { id: true, settlementDate: true, createdAt: true, amount: true, agentPercentage: true, agentShare: true, uplineShare: true, companyShare: true, commission: true, remarks: true, agent: { select: { name: true } }, identifier: { select: { value: true, type: true } } },
      orderBy: [{ settlementDate: "asc" }, { createdAt: "asc" }],
      take: 20_000,
    }),
  ]);
  const sides = settingBalanceSides([
    ...agents.map((row) => ({ name: row.agent.name, balance: num(row.currentBalance) })),
    ...uplines.map((row) => ({ name: row.name, balance: num(row.currentBalance) })),
    ...partners.map((row) => ({ name: row.name, balance: num(row.currentBalance) })),
  ]);
  const lines = await settlementAgentLines(settlements.map((row) => row.id));
  const rows = settlements.map((row) => {
    const agentLines = lines.get(row.id) ?? [];
    const own = multiSubAgentShares(row.identifier.type, row.amount.toString(), agentLines, { name: row.agent.name, agentPercentage: row.agentPercentage.toString() });
    const agentsText = own ? formatAgentShareNames(own) : (agentLines.length ? agentLines : [{ name: row.agent.name, rate: String(num(row.agentPercentage) / 100) }]).map((line) => `${line.name} ${Math.round(num(line.rate) * 100 * 10000) / 10000}%`).join(" · ");
    const agentShare = own ? own.reduce((sum, part) => sum + part.share, 0) : num(row.agentShare);
    // Self: the ID column reads "Agent [ID]", naming the agent stored on the settlement (who held the ID when it was posted).
    const label = isSelf ? selfAgentIdCell(row.agent.name, row.identifier.value) : null;
    return [dayStamp(row.settlementDate, row.createdAt), label ?? row.identifier.value, settingAmount(num(row.amount)), agentsText, settingAmount(agentShare), settingAmount(num(row.uplineShare)), commissionCell(row.commission), settingAmount(num(row.companyShare)), settlementRemark(row.remarks, row.identifier.value)];
  });
  return { title: `${company.name} Settling Report`, date: settingDate(), sides, settlements: { columns: ["Date", isSelf ? "Agent [ID]" : "ID", "Amount", "Agents", "Agent share", "Upline", "Commission", "Company share", "Remark"], rows } };
}
