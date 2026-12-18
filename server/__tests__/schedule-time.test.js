import { describe, it, expect } from 'vitest';
import st from '../utils/schedule-time.js';

const ms = (y, m, d, h, min = 0) => new Date(y, m - 1, d, h, min, 0, 0).getTime();

describe('定时任务时间计算', () => {
  it('每天：当天时间已过就落到明天，还没到就是今天', () => {
    const task = { schedule_type: 'daily', time_of_day: '09:00' };
    expect(st.nextRunMs(task, ms(2026, 1, 5, 8, 0))).toBe(ms(2026, 1, 5, 9, 0));
    expect(st.nextRunMs(task, ms(2026, 1, 5, 9, 0))).toBe(ms(2026, 1, 6, 9, 0));
  });

  it('工作日：周五之后跳到周一，跳过六日', () => {
    // 2026-01-09 是周五
    const task = { schedule_type: 'weekdays', time_of_day: '09:00' };
    expect(st.nextRunMs(task, ms(2026, 1, 9, 10, 0))).toBe(ms(2026, 1, 12, 9, 0));
  });

  it('每周：只在指定星期触发，0=周日', () => {
    const task = { schedule_type: 'weekly', weekday: 3, time_of_day: '09:30' };
    // 2026-01-05 周一 → 最近的周三 1/7
    expect(st.nextRunMs(task, ms(2026, 1, 5, 12, 0))).toBe(ms(2026, 1, 7, 9, 30));
    const sunday = { schedule_type: 'weekly', weekday: 0, time_of_day: '09:00' };
    expect(st.nextRunMs(sunday, ms(2026, 1, 5, 12, 0))).toBe(ms(2026, 1, 11, 9, 0));
  });

  it('自定义按周：可选多个星期（0=周日），只在这些天触发', () => {
    const task = { schedule_type: 'custom', custom_mode: 'weekly', weekdays: '3,5', time_of_day: '09:00' };
    // 2026-01-05 周一 12:00 → 周三 1/7
    expect(st.nextRunMs(task, ms(2026, 1, 5, 12, 0))).toBe(ms(2026, 1, 7, 9, 0));
    // 周五 1/9 10:00 已过 9 点 → 下周三 1/14
    expect(st.nextRunMs(task, ms(2026, 1, 9, 10, 0))).toBe(ms(2026, 1, 14, 9, 0));
    const weekend = { schedule_type: 'custom', custom_mode: 'weekly', weekdays: [0, 6], time_of_day: '09:00' };
    expect(st.nextRunMs(weekend, ms(2026, 1, 5, 12, 0))).toBe(ms(2026, 1, 10, 9, 0));
  });

  it('自定义按月：可选多个日期；当月不存在该日期时跳到后面的月份', () => {
    const task = { schedule_type: 'custom', custom_mode: 'monthly', month_days: '10,20', time_of_day: '09:00' };
    expect(st.nextRunMs(task, ms(2026, 1, 5, 12, 0))).toBe(ms(2026, 1, 10, 9, 0));
    expect(st.nextRunMs(task, ms(2026, 1, 20, 10, 0))).toBe(ms(2026, 2, 10, 9, 0));
    const d31 = { schedule_type: 'custom', custom_mode: 'monthly', month_days: '31', time_of_day: '09:00' };
    // 2026-02 没有 31 号 → 跳到 3/31
    expect(st.nextRunMs(d31, ms(2026, 2, 1, 12, 0))).toBe(ms(2026, 3, 31, 9, 0));
  });

  it('仅一次：按指定日期与时间触发，过时不触发；支持秒', () => {
    const task = { schedule_type: 'once', run_date: '2026-01-08', time_of_day: '23:06:30' };
    expect(st.nextRunMs(task, ms(2026, 1, 8, 22, 0))).toBe(ms(2026, 1, 8, 23, 6) + 30000);
    expect(st.nextRunMs(task, ms(2026, 1, 8, 23, 6) + 30000)).toBe(null);
    expect(st.nextRunMs({ schedule_type: 'once', run_date: '2026-02-30', time_of_day: '10:00' })).toBe(null);
  });

  it('RRULE：DTSTART + DAILY/WEEKLY/MONTHLY 与 COUNT/UNTIL/BYDAY/BYMONTHDAY', () => {
    // DAILY COUNT=1
    const daily = { schedule_type: 'rrule', rrule: 'DTSTART;TZID=Asia/Shanghai:20260108T230600\nRRULE:FREQ=DAILY;COUNT=1' };
    expect(st.nextRunMs(daily, ms(2026, 1, 8, 22, 0))).toBe(ms(2026, 1, 8, 23, 6));
    expect(st.nextRunMs(daily, ms(2026, 1, 8, 23, 7))).toBe(null);
    // WEEKLY BYDAY=MO,WE INTERVAL=1（2026-01-05 周一）
    const weekly = { schedule_type: 'rrule', rrule: 'DTSTART:20260105T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE' };
    expect(st.nextRunMs(weekly, ms(2026, 1, 5, 12, 0))).toBe(ms(2026, 1, 7, 9, 0));
    // MONTHLY BYMONTHDAY=15
    const monthly = { schedule_type: 'rrule', rrule: 'DTSTART:20260101T083000\nRRULE:FREQ=MONTHLY;BYMONTHDAY=15' };
    expect(st.nextRunMs(monthly, ms(2026, 1, 20, 0, 0))).toBe(ms(2026, 2, 15, 8, 30));
    // 带 TZID 的 DTSTART 按对应时区换算，不按系统时区硬套
    const utcRule = st.parseRrule('DTSTART;TZID=UTC:20260108T230600\nRRULE:FREQ=DAILY;COUNT=1');
    expect(utcRule.dtstartMs).toBe(Date.UTC(2026, 0, 8, 23, 6, 0));
    // 解析错误
    expect(st.parseRrule('RRULE:FREQ=DAILY').error).toContain('DTSTART');
    expect(st.parseRrule('DTSTART:20260101T090000\nRRULE:FREQ=HOURLY').error).toContain('FREQ');
    expect(st.parseRrule('DTSTART;TZID=No/Such_Zone:20260101T090000\nRRULE:FREQ=DAILY').error).toContain('时区');
  });

  it('非法时间/类型/空自定义返回 null', () => {
    expect(st.nextRunMs({ schedule_type: 'daily', time_of_day: '25:00' })).toBe(null);
    expect(st.nextRunMs({ schedule_type: 'monthly', time_of_day: '09:00' })).toBe(null);
    expect(st.nextRunMs({ schedule_type: 'custom', custom_mode: 'weekly', weekdays: '', time_of_day: '09:00' })).toBe(null);
    expect(st.nextRunMs({ schedule_type: 'custom', custom_mode: 'monthly', month_days: '', time_of_day: '09:00' })).toBe(null);
  });
});
