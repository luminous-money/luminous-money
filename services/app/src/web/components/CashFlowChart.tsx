/**
 * Cash flow month by month (shared/cashflow.ts): in up, out down, net as a point (the dashed line
 * joins them); the current month, still going, lighter. `ledger-graphs-ui`'s chart, but In and
 * Out: what's out includes principal, escrow and saving into retirement, not only expenses.
 */
import {
  alpha,
  Chart,
  LIGHT,
  monthLabel,
  moneyFormat,
  type ChartTheme,
} from "@luminous-money/ledger-graphs-ui";
import { useMemo } from "react";

import type { CashFlow } from "../../shared/cashflow.js";

export function CashFlowChart({
  data,
  theme = LIGHT,
  height = 230,
}: {
  data: CashFlow;
  theme?: ChartTheme;
  height?: number;
}) {
  const format = useMemo(() => moneyFormat(data.currency), [data.currency]);
  const option = useMemo(() => {
    const bar = (value: number, partial: boolean, color: string) => ({
      value,
      itemStyle: { color: partial ? alpha(color, 0.5) : color },
    });
    return {
      animationDuration: 600,
      aria: { enabled: true },
      textStyle: { fontFamily: theme.font, color: theme.text },
      grid: { left: 4, right: 48, top: 12, bottom: 24 },
      xAxis: {
        type: "category",
        data: data.months.map((m) => monthLabel(m.month)),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: theme.muted },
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
          data: data.months.map((m) => bar(m.in, m.partial, theme.accent)),
        },
        {
          name: "Out",
          type: "bar",
          stack: "flow",
          itemStyle: { borderRadius: [0, 0, 5, 5] },
          data: data.months.map((m) => bar(-m.out, m.partial, theme.accentSoft)),
        },
        {
          name: "Net",
          type: "line",
          data: data.months.map((m) => m.net),
          symbol: "circle",
          symbolSize: 9,
          itemStyle: { color: theme.background, borderColor: theme.text, borderWidth: 2 },
          lineStyle: { type: "dashed", color: theme.muted, width: 1.5 },
          z: 3,
        },
      ],
    };
  }, [data, theme, format]);
  const label = `Cash flow over ${data.months.length} months: in ${format(data.totals.in)}, out ${format(data.totals.out)}, net ${format(data.totals.net)}`;
  return <Chart option={option} height={height} label={label} />;
}
