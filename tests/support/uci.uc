import { access, readfile, writefile } from 'fs';
export function cursor(configDir,saveDir) {
 const path=getenv('SFO_TEST_UCI') || (configDir?configDir+'/sfo':getenv('SFO_TEST_LIVE_CONFIG'));
 let sections = path && access(path) ? json(readfile(path)) : {};
 return {
  load: (cfg) => {
   if (cfg && configDir && access(configDir + '/' + cfg)) {
    sections = json(readfile(configDir + '/' + cfg));
    return true;
   }
   return true;
  },
  get: (config, name, key) => key ? sections[name]?.[key] : sections[name]?.['.type'],
  get_all: (config, name) => sections[name] ? { ...sections[name], '.name': name } : null,
  foreach: (config, kind, fn) => { for (let name in keys(sections)) if (sections[name]['.type'] === kind) fn({ ...sections[name], '.name': name }); },
  set: (config, name, key, value) => { if (!sections[name]) sections[name] = {}; if (value == null) sections[name]['.type'] = key; else sections[name][key] = value; },
  delete: (config, name, key) => { if (key) { if(sections[name]) delete sections[name][key]; } else delete sections[name]; },
  rename: (config, name, old, key) => { sections[name][key] = sections[name][old]; delete sections[name][old]; },
  changes: () => ({ sfo: json(getenv('SFO_TEST_PENDING') || '[]') }),
  commit: () => { const output=getenv('SFO_TEST_UCI_SAVE') || (configDir?path:null);if(output)writefile(output,sprintf('%J',sections)); return true; }
 };
};
