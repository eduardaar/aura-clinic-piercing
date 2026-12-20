import { test } from "vitest";
import assert from "node:assert/strict";
test("intervalos de meia hora a três horas respeitam limites, cancelamento e troca de horário", async () => {
  const { appointmentWindow } = await import("../src/lib/calendarUtils.js");
  const date = "2026-12-16";
  const rows = [{ id: 3, appointment_date: date, appointment_time: "14:00", duration_minutes: 120 }];
  for (const [duration, end] of [
    [30, "14:30"],
    [60, "15:00"],
    [120, "16:00"],
    [180, "17:00"],
  ]) {
    assert.equal(appointmentWindow(date, "14:00", duration).label, "Término previsto às " + end);
  }
  assert.equal(appointmentWindow(date, "13:45", 30, rows).conflict, true);
  assert.equal(appointmentWindow(date, "15:00", 30, rows).conflict, true);
  assert.equal(appointmentWindow(date, "16:00", 30, rows).conflict, false);
  assert.equal(appointmentWindow(date, "14:30", 30, rows, 3).conflict, false);
  assert.equal(appointmentWindow(date, "14:30", 30, [{ ...rows[0], status: "cancelado" }]).conflict, false);
});

test("um cancelamento continua acessível sem cobrir a nova reserva", async () => {
  const { DailyAgenda } = await import("../src/features/agenda/Agenda");
  const { render, fireEvent } = await import("@testing-library/react/pure");
  const day = {
    date: new Date(2026, 11, 16),
    items: [
      { id: 1, appointment_time: "14:00", status: "cancelado" },
      { id: 2, appointment_time: "14:00", status: "confirmado" },
    ],
  };
  const view = render(<DailyAgenda day={day} renderEvent={item => <span>{item.status}</span>} />);
  try {
    assert.equal(view.container.querySelectorAll(".time-booking").length, 1);
    assert.ok(view.getByText("confirmado"));
    fireEvent.click(view.getByText(/Horários liberados/));
    assert.ok(view.getByText("cancelado"));
  } finally {
    view.unmount();
  }
});

test("a agenda diária separa reservas simultâneas entre horas e reaproveita a largura depois", async () => {
  const { buildDailyTimeline } = await import("../src/lib/calendarUtils.js");
  const { firstMinute, hours, appointments, maxLanes } = buildDailyTimeline([
    { appointment_time: "10:20", duration_minutes: 40 },
    { appointment_time: "09:45", end_time: "11:00" },
    { appointment_time: "10:00", duration_minutes: 30 },
    { appointment_time: "11:00", duration_minutes: 15 },
    { appointment_time: "23:45", duration_minutes: 15 },
  ]);

  assert.equal(firstMinute, 480);
  assert.equal(hours.at(-1), "23:00");
  assert.equal(maxLanes, 3);
  assert.deepEqual(appointments.map(({ lane, lanes }) => [lane, lanes]), [
    [0, 3], [1, 3], [2, 3], [0, 1], [0, 1],
  ]);
  assert.equal(appointments.at(-1).end, 1440);
});
