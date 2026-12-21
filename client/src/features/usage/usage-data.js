export const amount = (row, key) => Math.max(0, Number(row?.[key]) || 0);
export const usedTokens = row => amount(row,'prompt') + amount(row,'completion');
export const exactTokens = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:0}).format;
export const yuan = value => `¥${Number(value || 0).toFixed(4)}`;

// 只补数据范围内的日期，不扩大服务端返回的时间口径。用 UTC 做日期运算，规避夏令时。
export function completeDaily(rows) {
  const byDate = new Map(rows.filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d.day)).map(d=>[d.day,d]));
  const keys = [...byDate.keys()].sort();
  if (!keys.length) return [];
  const last = Date.parse(keys.at(-1));
  const result = [];
  for (let time = Date.parse(keys[0]); time <= last && result.length < 366; time += 86400000) {
    const day = new Date(time).toISOString().slice(0,10);
    result.push(byDate.get(day) || {day,prompt:0,completion:0,cached:0,cost:0});
  }
  return result;
}

export function ceiling(n) {
  if (!(n>0)) return 1;
  const p=10**Math.floor(Math.log10(n));
  return [1,2,2.5,5,10].find(step=>n<=step*p)*p;
}

// 每段控制点分别取两端的 Y，不穿越真实峰谷，也不会把零费用画成负数。
export function smoothPath(points) {
  return points.map(([x,y],i)=>{
    if(!i) return `M ${x} ${y}`;
    const [px,py]=points[i-1], m=(x+px)/2;
    return `C ${m} ${py}, ${m} ${y}, ${x} ${y}`;
  }).join(' ');
}
