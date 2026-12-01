import type {ProductionService} from '../connections/serviceCatalog';
import type {ProductionSelection} from '../productionSelection';

export function matchesProductionService(service:ProductionService,selection:ProductionSelection|null|undefined):boolean {
 return !!selection&&service.provider===selection.provider&&service.adapter===selection.adapter&&service.routing===selection.routing&&
  (selection.routing==='suanli-pool'?service.connectionVersionId==null&&selection.connectionVersionId===undefined:service.connectionVersionId===selection.connectionVersionId);
}

export function productionModelSelection(services:ProductionService[],value:string,capability:ProductionSelection['capability']):ProductionSelection|null {
 for(const service of services)for(const model of service.models)if(value===`${service.id}:${model}`){
  if(service.routing==='suanli-pool')return capability==='video'&&service.executable?{capability,provider:service.provider,adapter:service.adapter,model,routing:service.routing}:null;
  return {capability,provider:service.provider,adapter:service.adapter,model,...(service.connectionVersionId?{connectionVersionId:service.connectionVersionId}:{})};
 }
 return null;
}
