import { createRuntimeEndpointAdapterFacet, runtimeConfigExact, runtimeConfigObject, runtimeConfigPositiveInteger, runtimeConfigString } from '@hypit/runtime-local/extension';
import { cards } from './provider.js';

export default {
  format: 'hypit.package@1',
  facets: [
    createRuntimeEndpointAdapterFacet({
      use: '@narralume/hypit-provider',
      activate(context) {
        const config = runtimeConfigObject(context.config, '叙光显卡');
        runtimeConfigExact(config, ['api', 'project', 'wires', 'concurrency'], '叙光显卡');
        return {
          endpoint: cards({
            instance: context.instance,
            pool: context.pool,
            api: runtimeConfigString(config.api, 'api'),
            project: runtimeConfigString(config.project, 'project'),
            wires: config.wires,
            concurrency: runtimeConfigPositiveInteger(config.concurrency, 'concurrency') ?? 8,
          }),
        };
      },
    }),
  ],
};
