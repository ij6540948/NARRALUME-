// 把 shuohao-skills/character-refs 的现成函数接给主控：标准输入收一个请求，标准输出回结果。提示词、版本、过期判断都由它算。
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const root = pathToFileURL(`${process.argv[2]}/scripts/`);
const core = await import(new URL('core.mjs', root));
const looks = await import(new URL('looks.mjs', root));
const ask = JSON.parse(readFileSync(0, 'utf-8'));
const outfitOf = (asset) => Object.keys(asset.outfits)[0];

const answers = {
  looks: () => looks.LOOKS.map((l) => ({ ...looks.lookSnapshot(l), name: looks.lookName(l) })),
  check: () => core.intakeProblems(ask.intake),
  create: () => core.assetFromIntake(ask.intake, ask.look),
  plan() {
    const id = outfitOf(ask.asset);
    const outfit = ask.asset.outfits[id];
    return Object.entries(core.allViews(outfit)).map(([view, spec]) => {
      const { text, negative, ratio, refs } = core.buildPrompt(ask.asset, id, view);
      const usable = view === core.ANCHOR ? [] : refs.filter((r) => core.current(outfit, r) && !core.staleCodes(ask.asset, id, r).length);
      return { view, label: spec.label, tier: spec.tier, kind: spec.kind, text, negative, ratio, refs: usable, anchor: view === core.ANCHOR, stale: core.staleReasons(ask.asset, id, view) };
    });
  },
  record() {
    const id = outfitOf(ask.asset);
    const outfit = ask.asset.outfits[id];
    const prompt = core.buildPrompt(ask.asset, id, ask.view);
    const refs = ask.view === core.ANCHOR ? [] : core.resolveRefs(ask.asset, id, prompt).refs;
    const { version, buf } = core.recordVersion(ask.asset, id, ask.view, { buf: readFileSync(ask.input), model: ask.model, prompt, refs });
    if (ask.view === core.ANCHOR) version.confirmed = true;
    writeFileSync(ask.output, buf);
    return { asset: ask.asset, gates: version.gates, layers: core.resolveLayers({ ...ask.asset, outfits: { [id]: outfit } }, id) };
  },
};

process.stdout.write(JSON.stringify(answers[ask.do]()));
