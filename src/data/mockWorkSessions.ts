import { daysOfMonth, isBusinessDay, localDayStartMs, type RawHoursItem } from "../services/azure/workSessionsUtils";

export const MOCK_USER_EMAIL = "dev.exemplo@example.com";

const HOUR_MS = 3_600_000;

function session(itemId: number, day: string, startHourLocal: number, endHourLocal: number, email = MOCK_USER_EMAIL) {
  const base = localDayStartMs(day);
  const start = new Date(base + startHourLocal * HOUR_MS).toISOString();
  const end = new Date(base + endHourLocal * HOUR_MS).toISOString();
  return { id: `ws-${itemId}-${day}-${startHourLocal}`, name: `${email} @ ${start}`, workItemId: itemId, userEmail: email, start, end, notes: "" };
}

/** Itens fictícios (sem dado real) para o mês pedido: cobre meta batida, abaixo, acima, dia vazio e cruzando meia-noite. */
export function buildMockRawItems(monthKey: string): RawHoursItem[] {
  const businessDays = daysOfMonth(monthKey).filter(isBusinessDay);
  const items: RawHoursItem[] = [];
  let nextId = 900001;

  businessDays.forEach((day, index) => {
    const pattern = index % 5; // 0: 8h, 1: 6h30, 2: 9h30, 3: sem horas, 4: 8h em duas issues
    if (pattern === 3) return;

    const issueId = nextId++;
    const card = 700000 + index;
    const sessions =
      pattern === 0
        ? [session(issueId, day, 8, 12), session(issueId, day, 13, 17)]
        : pattern === 1
          ? [session(issueId, day, 8, 12), session(issueId, day, 13, 15.5)]
          : pattern === 2
            ? [session(issueId, day, 8, 12), session(issueId, day, 13, 18.5)]
            : [session(issueId, day, 8, 12)];

    items.push({
      id: issueId,
      title: `${card} - Atividade fictícia ${index + 1}`,
      state: "Closed",
      description: "<ul><li>Análise do cenário</li><li>Criação de teste</li></ul>",
      workSessionEntry: JSON.stringify(sessions),
    });

    if (pattern === 4) {
      const second = nextId++;
      items.push({
        id: second,
        type: "Bug",
        title: `Bug fictício ${second}`,
        state: "Closed",
        description: "<ul><li>Revisão de código</li></ul>",
        workSessionEntry: JSON.stringify([session(second, day, 13, 17), session(second, day, 17, 17.5, "outra.pessoa@example.com")]),
      });
    }
  });

  items.push({ id: nextId++, title: "Sem prefixo numérico", state: "Closed", description: "", workSessionEntry: "" });
  return items;
}
