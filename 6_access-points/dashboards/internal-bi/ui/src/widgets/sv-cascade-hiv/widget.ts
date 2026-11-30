/** HIV care-pathway volumes: bi_service.mart_programme_cascade, stages and labels set in the gateway fetcher. */
import type { WidgetDef } from '../../runtime/types';
import { renderCascade } from '../_shared/cascade';

const def: WidgetDef = { id: 'sv-cascade-hiv', render: renderCascade };
export default def;
