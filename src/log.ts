const ts = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

export const log = {
  info: (m: string) => console.log(`${ts()} INFO  ${m}`),
  warn: (m: string) => console.warn(`${ts()} WARN  ${m}`),
  error: (m: string) => console.error(`${ts()} ERROR ${m}`),
};
