import { useCallback, useEffect, useMemo, useState } from "react";
import { APP_CONFIG, DAILY_HOURS_TARGET } from "../config/appConfig";
import { DATA_SOURCE } from "../config/dataSource";
import { sanitizeErrorMessage } from "../services/errors/apiErrorMapper";
import { getMyHours } from "../services/azure/workSessionsService";
import {
  currentMonthKey,
  daysOfMonth,
  extractActivities,
  formatHours,
  formatLocalTime,
  isBusinessDay,
  shiftMonth,
  todayKey,
  weekdayOf,
  type CardInfo,
  type DayRecord,
  type MonthHours,
} from "../services/azure/workSessionsUtils";

interface HorasPageProps {
  pat: string;
  onOpenSettings: () => void;
}

type DayStatus = "none" | "under" | "ok" | "over" | "neutral";

const WEEKDAY_LONG = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const WEEKDAY_SHORT = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const MONTH_NAMES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];
const HALF_MINUTE_IN_HOURS = 1 / 120;

// Classes literais (o Tailwind precisa enxergá-las por inteiro).
const STATUS_STYLES: Record<DayStatus, { cell: string; bar: string; label: string }> = {
  none: {
    cell: "bg-[var(--badge-red-bg)] border-[var(--badge-red-border)] text-[var(--badge-red-text)]",
    bar: "bg-[var(--badge-red-text)]",
    label: "sem horas",
  },
  under: {
    cell: "bg-[var(--badge-amber-bg)] border-[var(--badge-amber-border)] text-[var(--badge-amber-text)]",
    bar: "bg-[var(--badge-amber-text)]",
    label: "abaixo da meta",
  },
  ok: {
    cell: "bg-[var(--badge-green-bg)] border-[var(--badge-green-border)] text-[var(--badge-green-text)]",
    bar: "bg-[var(--badge-green-text)]",
    label: "meta batida",
  },
  over: {
    cell: "bg-[var(--badge-blue-bg)] border-[var(--badge-blue-border)] text-[var(--badge-blue-text)]",
    bar: "bg-[var(--badge-blue-text)]",
    label: "acima da meta",
  },
  neutral: {
    cell: "bg-[var(--color-surface)] border-[var(--color-border)] text-[var(--color-text)]",
    bar: "bg-[var(--color-accent)]",
    label: "",
  },
};

function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return `${MONTH_NAMES[m - 1]} de ${y}`;
}

function formatDayBR(day: string): string {
  const [y, m, d] = day.split("-");
  return `${d}/${m}/${y}`;
}

function dayStatus(day: string, hours: number, today: string): DayStatus {
  if (!isBusinessDay(day)) return "neutral";
  const isPast = day < today;
  if (hours <= 0) return isPast ? "none" : "neutral";
  if (Math.abs(hours - DAILY_HOURS_TARGET) < HALF_MINUTE_IN_HOURS) return "ok";
  if (hours > DAILY_HOURS_TARGET) return "over";
  return isPast ? "under" : "neutral";
}

function workItemUrl(id: number | string): string {
  const { organization, project } = APP_CONFIG.azureDevOps;
  return `https://dev.azure.com/${organization}/${project}/_workitems/edit/${id}`;
}

function SkeletonGrid() {
  return (
    <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(150px,1fr))]" aria-busy="true" aria-label="Carregando horas">
      {Array.from({ length: 14 }, (_, i) => (
        <div key={i} className="h-24 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] animate-pulse" />
      ))}
    </div>
  );
}

function StatBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-xs text-[var(--color-text-muted)]">{label}</span>
      <span className="text-lg font-semibold text-[var(--color-text)] leading-tight">{value}</span>
    </div>
  );
}

function RecordCard({ record }: { record: DayRecord }) {
  const { item } = record;
  // Só Issues de apontamento têm lista de atividades; a descrição de um Bug/Story é outra coisa.
  const activities = useMemo(() => (item.isIssue ? extractActivities(item.description) : []), [item.isIssue, item.description]);

  return (
    <li className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-soft)] p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-semibold text-[var(--color-text)]">
          {formatLocalTime(record.startMs)}–{formatLocalTime(record.endMs, true)}
        </span>
        <span className="rounded-md border border-[var(--badge-blue-border)] bg-[var(--badge-blue-bg)] px-1.5 py-0.5 text-xs font-medium text-[var(--badge-blue-text)]">
          {formatHours(record.hours)}
        </span>
        {item.isIssue && (
          <a
            href={workItemUrl(item.id)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--color-accent)] hover:underline"
          >
            Issue #{item.id}
          </a>
        )}
      </div>
      {/* Horas lançadas direto no card: o cabeçalho do grupo já traz número e título. */}
      {item.isIssue && <p className="mt-1 text-sm text-[var(--color-text)]">{item.displayTitle}</p>}
      {activities.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-xs text-[var(--color-text-soft)] space-y-0.5">
          {activities.map((text, i) => (
            <li key={i}>{text}</li>
          ))}
        </ul>
      )}
    </li>
  );
}

function CardGroup({ card, cardNumber, records }: { card?: CardInfo; cardNumber: string; records: DayRecord[] }) {
  const total = records.reduce((acc, r) => acc + r.hours, 0);

  return (
    <li className="rounded-xl border border-[var(--color-border)] p-3">
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        {cardNumber ? (
          <>
            <a
              href={workItemUrl(cardNumber)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-semibold text-[var(--color-accent)] hover:underline"
            >
              #{cardNumber}
            </a>
            {card?.title && <span className="text-sm font-medium text-[var(--color-text)]">{card.title}</span>}
          </>
        ) : (
          <span className="text-sm font-semibold text-[var(--color-text)]">Sem card identificado</span>
        )}
        <span className="ml-auto text-sm font-semibold text-[var(--color-text)]">{formatHours(total)}</span>
      </div>
      <ul className="space-y-2">
        {records.map((record) => (
          <RecordCard key={`${record.sessionId}-${record.startMs}`} record={record} />
        ))}
      </ul>
    </li>
  );
}

export default function HorasPage({ pat, onOpenSettings }: HorasPageProps) {
  const [month, setMonth] = useState<string>(() => currentMonthKey());
  const [data, setData] = useState<MonthHours | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [forceRefresh, setForceRefresh] = useState(false);

  const needsPat = DATA_SOURCE !== "mock" && !pat.trim();
  const today = todayKey();

  useEffect(() => {
    if (needsPat) return;
    let cancelled = false;
    setIsLoading(true);
    setError("");

    getMyHours(pat, month, forceRefresh)
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setData(null);
          setError(sanitizeErrorMessage(err, "Não foi possível carregar suas horas. Tente novamente."));
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // forceRefresh só é lido junto com reloadToken.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pat, month, reloadToken, needsPat]);

  const goToMonth = useCallback((next: string) => {
    setSelectedDay(null);
    setForceRefresh(false);
    setMonth(next);
  }, []);

  function reload(force: boolean) {
    setForceRefresh(force);
    setReloadToken((t) => t + 1);
  }

  const days = useMemo(() => daysOfMonth(month), [month]);

  const summary = useMemo(() => {
    const map = data?.days ?? {};
    const total = Object.values(map).reduce((acc, d) => acc + d.totalHours, 0);
    const daysWithRecords = Object.values(map).filter((d) => d.totalHours > 0).length;
    // Dias úteis decorridos: anteriores a hoje, mais hoje se já tiver registro.
    const elapsed = days.filter((d) => isBusinessDay(d) && (d < today || (d === today && (map[d]?.totalHours ?? 0) > 0))).length;
    return { total, daysWithRecords, average: elapsed > 0 ? total / elapsed : null };
  }, [data, days, today]);

  const hasAnyRecord = summary.daysWithRecords > 0;
  const selected = selectedDay ? data?.days[selectedDay] : undefined;

  // Registros do dia agrupados por card (ordem do primeiro horário de cada card).
  const cardGroups = useMemo(() => {
    const groups = new Map<string, DayRecord[]>();
    for (const record of selected?.registros ?? []) {
      const key = record.item.cardNumber ?? "";
      groups.set(key, [...(groups.get(key) ?? []), record]);
    }
    return [...groups.entries()];
  }, [selected]);

  if (needsPat) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-md rounded-xl border border-[var(--badge-amber-border)] bg-[var(--badge-amber-bg)] p-5 text-center text-[var(--badge-amber-text)]">
          <p className="text-sm font-medium">Configure seu PAT do Azure DevOps para ver suas horas.</p>
          <button
            onClick={onOpenSettings}
            className="mt-3 rounded-lg border border-[var(--badge-amber-border)] bg-[var(--color-surface)] px-3 py-1.5 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg)]"
          >
            Abrir Configurações
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3 p-4">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => goToMonth(shiftMonth(month, -1))}
            className="rounded-lg border border-[var(--color-border)] px-2.5 py-1 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg)]"
            aria-label="Mês anterior"
          >
            ← Anterior
          </button>
          <button
            onClick={() => goToMonth(currentMonthKey())}
            className="rounded-lg border border-[var(--color-border)] px-2.5 py-1 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg)]"
          >
            Hoje
          </button>
          <button
            onClick={() => goToMonth(shiftMonth(month, 1))}
            className="rounded-lg border border-[var(--color-border)] px-2.5 py-1 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg)]"
            aria-label="Próximo mês"
          >
            Próximo →
          </button>
          <h2 className="ml-2 text-base font-semibold text-[var(--color-text)]">⏱️ {monthLabel(month)}</h2>
        </div>

        <div className="flex items-center gap-6">
          <StatBlock label="Total no mês" value={formatHours(summary.total)} />
          <StatBlock label="Dias com registro" value={String(summary.daysWithRecords)} />
          <StatBlock label="Média por dia útil" value={summary.average === null ? "—" : formatHours(summary.average)} />
          <button
            onClick={() => reload(true)}
            disabled={isLoading}
            className="rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg)] disabled:opacity-50"
          >
            {isLoading ? "Atualizando…" : "Atualizar"}
          </button>
        </div>
      </div>

      {data && data.ignoredCount > 0 && (
        <p className="text-xs text-[var(--color-text-muted)]">
          {data.ignoredCount} {data.ignoredCount === 1 ? "item sem" : "itens sem"} registro de sessão válido{" "}
          {data.ignoredCount === 1 ? "foi ignorado" : "foram ignorados"}.
        </p>
      )}

      {/* Resumo por dia */}
      <section className="max-h-[48%] overflow-y-auto shrink-0" aria-label="Resumo por dia">
        {isLoading && !data ? (
          <SkeletonGrid />
        ) : error ? (
          <div className="rounded-xl border border-[var(--badge-red-border)] bg-[var(--badge-red-bg)] p-4 text-sm text-[var(--badge-red-text)]">
            <p>{error}</p>
            <button
              onClick={() => reload(true)}
              className="mt-2 rounded-lg border border-[var(--badge-red-border)] bg-[var(--color-surface)] px-3 py-1 text-[var(--color-text)] hover:bg-[var(--color-bg)]"
            >
              Tentar de novo
            </button>
          </div>
        ) : data && !hasAnyRecord ? (
          <div className="rounded-xl border border-dashed border-[var(--color-border)] p-6 text-center text-sm text-[var(--color-text-muted)]">
            Nenhum registro de horas em {monthLabel(month)}.
          </div>
        ) : (
          <div className={`grid gap-2 grid-cols-[repeat(auto-fill,minmax(150px,1fr))] ${isLoading ? "opacity-60" : ""}`}>
            {days.map((day) => {
              const info = data?.days[day];
              const hours = info?.totalHours ?? 0;
              const status = dayStatus(day, hours, today);
              const style = STATUS_STYLES[status];
              const weekend = !isBusinessDay(day);
              const isSelected = day === selectedDay;
              const isToday = day === today;
              const widthPct = Math.min(hours / DAILY_HOURS_TARGET, 1) * 100;
              const wd = weekdayOf(day);

              return (
                <button
                  key={day}
                  onClick={() => setSelectedDay(day)}
                  aria-pressed={isSelected}
                  title={style.label || undefined}
                  className={`flex flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-shadow ${style.cell} ${
                    weekend ? "opacity-60" : ""
                  } ${isSelected ? "ring-2 ring-[var(--color-accent)] shadow-md" : "hover:shadow-sm"}`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold">
                      {day.slice(8)}/{day.slice(5, 7)} · {WEEKDAY_SHORT[wd]}
                    </span>
                    {isToday && (
                      <span className="rounded bg-[var(--color-accent)] px-1 text-[10px] font-medium text-[var(--color-surface)]">
                        hoje
                      </span>
                    )}
                  </div>
                  <div className="text-lg font-semibold leading-none">{hours > 0 ? formatHours(hours) : "—"}</div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-border)]">
                    <div className={`h-full rounded-full ${style.bar}`} style={{ width: `${widthPct}%` }} />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Detalhe do dia */}
      <section
        className="flex-1 min-h-0 overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
        aria-label="Registros do dia"
      >
        {!selectedDay ? (
          <p className="text-sm text-[var(--color-text-muted)]">Selecione um dia para ver os registros</p>
        ) : (
          <>
            <h3 className="mb-3 text-base font-semibold text-[var(--color-text)]">
              {WEEKDAY_LONG[weekdayOf(selectedDay)]}, {formatDayBR(selectedDay)} · {formatHours(selected?.totalHours ?? 0)}
            </h3>
            {selected && selected.registros.length > 0 ? (
              <ul className="space-y-3">
                {cardGroups.map(([cardNumber, records]) => (
                  <CardGroup key={cardNumber || "sem-card"} cardNumber={cardNumber} card={data?.cards[cardNumber]} records={records} />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-[var(--color-text-muted)]">Nenhum registro neste dia.</p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
