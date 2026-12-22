<?php
// Dumps every function of Moodle's official mobile service, with its parameters, as JSON.
// Usage: php dump-functions.php /path/to/moodle > out.json
define('CLI_SCRIPT', true);
require($argv[1] . '/config.php');
require_once($CFG->libdir . '/externallib.php');

function shape($d) {
    if ($d instanceof \core_external\external_single_structure) {
        $r = ['t' => 'object', 'p' => []];
        foreach ($d->keys as $k => $v) {
            $r['p'][$k] = shape($v);
        }
        $r['p'] = (object)$r['p'];
    } else if ($d instanceof \core_external\external_multiple_structure) {
        $r = ['t' => 'array', 'i' => shape($d->content)];
    } else {
        $types = [PARAM_INT => 'int', PARAM_FLOAT => 'number', PARAM_BOOL => 'bool'];
        $r = ['t' => $types[$d->type] ?? 'string'];
    }
    if ($d->desc) {
        $r['d'] = trim(preg_replace('/\s+/', ' ', $d->desc));
    }
    if ($d->required != VALUE_REQUIRED) {
        $r['o'] = 1;
        if ($d->required == VALUE_DEFAULT && is_scalar($d->default) && $d->default !== '') {
            $r['v'] = $d->default;
        }
    }
    return $r;
}
$out = [];
$sql = "SELECT f.* FROM {external_functions} f JOIN {external_services_functions} sf ON sf.functionname = f.name
        JOIN {external_services} s ON s.id = sf.externalserviceid WHERE s.shortname = 'moodle_mobile_app' ORDER BY f.name";
foreach ($DB->get_records_sql($sql) as $f) {
    try {
        $i = \core_external\external_api::external_function_info($f);
        $p = shape($i->parameters_desc)['p'];
        $out[$f->name] = ['type' => $i->type, 'desc' => trim(preg_replace('/\s+/', ' ', $i->description)), 'params' => $p];
    } catch (\Throwable $e) {
        fwrite(STDERR, "$f->name: {$e->getMessage()}\n");
    }
}
echo json_encode($out, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
