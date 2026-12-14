const labels = new Map([
 ['api-server','服务端 API'], ['admin','管理后台'], ['worker','后台任务'],
 ['scheduler','定时任务'], ['h5','H5'], ['voiceprint','声纹服务'],
]);

const serviceNames = new Map([
 ['api-server','API'], ['admin','Admin'], ['worker','Worker'],
 ['scheduler','Scheduler'], ['h5','H5'], ['voiceprint','Voiceprint'],
]);

export function describeServerServices(roles, {short = false} = {}) {
 const names = short ? serviceNames : labels;
 const services = roles.split(',').map(role=>names.get(role));
 if (services.includes(undefined) || new Set(services).size !== services.length) return '';
 return services.join(' · ');
}
