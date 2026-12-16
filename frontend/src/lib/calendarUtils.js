import { asArray, formatDate } from "./utils";

export function buildCalendar(items, mode, currentDate) {
  const safeItems = asArray(items);
  const base = new Date(currentDate.getFullYear(), currentDate.getMonth(), currentDate.getDate());
  const days = mode === "mensal" ? buildMonthDays(base) : mode === "semanal" ? buildWeekDays(base) : [base];
  const mappedDays = days.map((date) => {
    const key = dateKey(date);
    return {
      date,
      key,
      isOutside: mode === "mensal" && date.getMonth() !== base.getMonth(),
      isToday: key === dateKey(new Date()),
      items: safeItems
        .filter((item) => item?.appointment_date === key)
        .sort((a, b) => String(a?.appointment_time || "").localeCompare(String(b?.appointment_time || "")))
    };
  });
  return { title: calendarTitle(base, mode), days: mappedDays };
}

export function buildMonthDays(date) {
  const firstDay = new Date(date.getFullYear(), date.getMonth(), 1);
  const start = addDays(firstDay, -firstDay.getDay());
  return Array.from({ length: 42 }, (_, index) => addDays(start, index));
}

export function buildWeekDays(date) {
  const start = addDays(date, -date.getDay());
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

export function buildTimeSlots(items) {
  const safeItems = asArray(items);
  const baseHours = Array.from({ length: 11 }, (_, index) => `${String(index + 8).padStart(2, "0")}:00`);
  const eventHours = safeItems.map((item) => `${String(item?.appointment_time || "00").slice(0, 2)}:00`);
  const first=Math.min(8,...eventHours.map(h=>Number(h.slice(0,2))));
  const last=Math.max(baseHours.length+7,...safeItems.map(item=>Number((item.end_time || item.appointment_time || "00").slice(0,2))));
  return Array.from({length:last-first+1},(_,i)=>String(i+first).padStart(2,"0")+":00").map((hour) => ({
    hour,
    items: safeItems.filter((item) => String(item?.appointment_time || "").slice(0, 2) === hour.slice(0, 2))
  }));
}

export function movePeriod(date, mode, direction) {
  if (mode === "mensal") return new Date(date.getFullYear(), date.getMonth() + direction, 1);
  if (mode === "semanal") return addDays(date, direction * 7);
  return addDays(date, direction);
}

export function calendarTitle(date, mode) {
  if (mode === "mensal") return date.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  if (mode === "semanal") {
    const week = buildWeekDays(date);
    return `${formatDate(dateKey(week[0]))} - ${formatDate(dateKey(week[6]))}`;
  }
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric" });
}

export function addDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function dateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function clockMinutes(time){
  const [hours,minutes]=String(time || "").split(":").map(Number);
  return hours*60+minutes;
}

export const occupiedWarning="Este horário já está ocupado por outro atendimento. Selecione um horário disponível.";

export function appointmentWindow(date,time,duration,appointments=[],excludeId=null){
  const start=clockMinutes(time);
  const end=start+Number(duration);
  if(!date || !Number.isFinite(end) || !duration) return {label:"",conflict:false};
  const conflict=appointments.some(row=>{
    if((excludeId && Number(row.id)===Number(excludeId)) || row.appointment_date!==date ||
      ["cancelado","recusado","remarcado","nao_compareceu"].includes(row.status)) return false;
    const from=clockMinutes(row.appointment_time);
    const until=row.end_time?clockMinutes(row.end_time):from+Number(row.duration_minutes||40);
    return start<until && end>from;
  });
  const label=end>=1440?"O atendimento deve terminar no mesmo dia.":"Término previsto às "+String(Math.floor(end/60)).padStart(2,"0")+":"+String(end%60).padStart(2,"0");
  return {label,conflict};
}
