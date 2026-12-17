/**
 * Cash flow month by month (shared/cashflow.ts): in up, out down, net as a point (the dashed line
 * joins them); the current month, still going, lighter. `ledger-graphs-ui`'s chart, but In and
 * Out: what's out includes principal, escrow and saving into retirement, not only expenses.
 * Tapping a month (its bars, its point or its name) calls `onMonth`; `selected`, one month,
 * dims the others.
 */
import {
  alpha,
  Chart,
  LIGHT,
  monthLabel,
  moneyFormat,
  type ChartClick,
  type ChartTheme,
} from "@luminous-money/ledger-graphs-ui";
import { useCallback, useMemo } from "react";

import type { CashFlow } from "../../shared/cashflow.js";

export function CashFlowChart({
  data,
  theme = LIGHT,
  height = 230,
  selected,
  onMonth,
}: {
  data: CashFlow;
  theme?: ChartTheme;
  height?: number;
  /** The month chosen (YYYY-MM), if any: the others are dimmed. */
  selected?: string | undefined;
  onMonth?: (month: string) => void;
}) {
  const format = useMemo(() => moneyFormat(data.currency), [data.currency]);
  const option = useMemo(() => {
    const chosen = data.months.some((m) => m.month === selected) ? selected : undefined;
    const dim = (month: string) => !!chosen && month !== chosen;
    const bar = (value: number, partial: boolean, month: string, color: string) => ({
      value,
      itemStyle: {
        color: partial ? alpha(color, 0.5) : color,
        ...(dim(month) ? { opacity: 0.25 } : {}),
      },
    });
    return {
      animationDuration: 600,
      aria: { enabled: true },
      textStyle: { fontFamily: theme.font, color: theme.text },
      grid: { left: 4, right: 48, top: 12, bottom: 24 },
      xAxis: {
        type: "category",
        // The month chosen named in bold.
        data: data.months.map((m) => ({
          value: monthLabel(m.month),
          ...(m.month === chosen ? { textStyle: { color: theme.text, fontWeight: 700 } } : {}),
        })),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: theme.muted },
        // A month's name taps it too.
        triggerEvent: !!onMonth,
      },
      yAxis: {
        type: "value",
        position: "right",
        splitNumber: 4,
        axisLabel: { color: theme.muted, formatter: (n: number) => format(n, "compact") },
        splitLine: { lineStyle: { color: theme.grid } },
      },
      tooltip: {
        trigger: "axis",
        confine: true,
        axisPointer: { type: "shadow" },
        formatter: (items: { dataIndex?: number }[]) => {
          const m = data.months[items[0]?.dataIndex ?? 0]!;
          return [
            `<b>${monthLabel(m.month, true)}${m.partial ? " (so far)" : ""}</b>`,
            `In ${format(m.in, "cents")}`,
            `Out ${format(m.out, "cents")}`,
            `Net ${format(m.net, "cents")}`,
          ].join("<br/>");
        },
      },
      series: [
        {
          name: "In",
          type: "bar",
          stack: "flow",
          barWidth: "46%",
          itemStyle: { borderRadius: [5, 5, 0, 0] },
          data: data.months.map((m) => bar(m.in, m.partial, m.month, theme.accent)),
        },
        {
          name: "Out",
          type: "bar",
          stack: "flow",
          itemStyle: { borderRadius: [0, 0, 5, 5] },
          data: data.months.map((m) => bar(-m.out, m.partial, m.month, theme.accentSoft)),
        },
        {
          name: "Net",
          type: "line",
          data: data.months.map((m) => ({
            value: m.net,
            ...(dim(m.month) ? { itemStyle: { opacity: 0.25 } } : {}),
          })),
          symbol: "circle",
          symbolSize: 9,
          itemStyle: { color: theme.background, borderColor: theme.text, borderWidth: 2 },
          lineStyle: { type: "dashed", color: theme.muted, width: 1.5 },
          z: 3,
        },
      ],
    };
  }, [data, theme, format, selected, onMonth]);
  const chosen = data.months.find((m) => m.month === selected);
  const label = `Cash flow over ${data.months.length} months: in ${format(data.totals.in)}, out ${format(data.totals.out)}, net ${format(data.totals.net)}${chosen ? `; ${monthLabel(chosen.month, true)} chosen` : ""}`;
  const click = useCallback(
    (item: ChartClick) => {
      if (!onMonth) return;
      // A bar or a point says its index; a month's name, its label.
      const named = (item as { value?: unknown }).value;
      const index =
        (item as { componentType?: string }).componentType === "xAxis"
          ? data.months.findIndex((m) => monthLabel(m.month) === named)
          : item.dataIndex;
      const month = data.months[index]?.month;
      if (month) onMonth(month);
    },
    [onMonth, data.months]
  );
  return (
    <Chart option={option} height={height} label={label} {...(onMonth ? { onClick: click } : {})} />
  );
}
