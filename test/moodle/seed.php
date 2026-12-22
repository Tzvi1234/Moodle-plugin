<?php
// Seeds a disposable local Moodle for the integration tests. Never run it on a real site.
// Usage: php seed.php /path/to/moodle
define('CLI_SCRIPT', true);
// Moodle's question generators need PHPUnit's classes: point PHPUNIT_AUTOLOAD at any vendor/autoload.php that has them.
require(getenv('PHPUNIT_AUTOLOAD') ?: die("Set PHPUNIT_AUTOLOAD\n"));
require($argv[1] . '/config.php');
if (!preg_match('~^http://localhost:~', $CFG->wwwroot)) {
    die("Refusing to seed a non-local site\n");
}
$CFG->debug = E_ALL; $CFG->debugdisplay = 1; $CFG->debugdeveloper = true;
$lib = $CFG->libdir;
require_once($lib . '/adminlib.php');
require_once($lib . '/testing/generator/lib.php');
require_once($lib . '/filelib.php');
require_once($lib . '/enrollib.php');
\core\session\manager::set_user(get_admin());

set_config('enablewebservices', 1);
(new admin_setting_enablemobileservice('enablemobilewebservice', 'x', '', 0))->write_setting(1);
set_config('typeoflogin', 2, 'tool_mobile');
set_config('passwordpolicy', 0);

$g = new testing_data_generator();
$student = $g->create_user(['username' => 'student', 'password' => 'student', 'firstname' => 'Dana', 'lastname' => 'Levi']);
$other = $g->create_user(['username' => 'student2', 'password' => 'student2', 'firstname' => 'Noam', 'lastname' => 'Katz']);
$teacher = $g->create_user(['username' => 'teacher', 'password' => 'teacher', 'firstname' => 'Tal', 'lastname' => 'Mor']);
$course = $g->create_course(['fullname' => 'Calculus 1', 'shortname' => 'CALC1', 'enablecompletion' => 1, 'numsections' => 3]);
$course2 = $g->create_course(['fullname' => 'Physics 1', 'shortname' => 'PHYS1']);
foreach ([$course, $course2] as $c) {
    $g->enrol_user($student->id, $c->id, 'student');
    $g->enrol_user($other->id, $c->id, 'student');
    $g->enrol_user($teacher->id, $c->id, 'editingteacher');
}

function seed_file($cmid, $component, $area, $name, $path) {
    get_file_storage()->create_file_from_pathname(['contextid' => context_module::instance($cmid)->id,
        'component' => $component, 'filearea' => $area, 'itemid' => 0, 'filepath' => '/', 'filename' => $name], $path);
}
$fx = __DIR__ . '/fixtures';
$g->create_module('page', ['course' => $course->id, 'section' => 1, 'name' => 'Welcome page',
    'content' => '<p>Office hours are <b>Tuesday 14:00</b>.</p>', 'completion' => 1]);
foreach (['notes.pdf', 'notes.docx', 'notes.pptx'] as $f) {
    $r = $g->create_module('resource', ['course' => $course->id, 'section' => 1, 'name' => 'Lecture ' . $f,
        'defaultfilename' => $f]);
    $fs = get_file_storage();
    $fs->delete_area_files(context_module::instance($r->cmid)->id, 'mod_resource', 'content');
    seed_file($r->cmid, 'mod_resource', 'content', $f, "$fx/$f");
}
$folder = $g->create_module('folder', ['course' => $course->id, 'section' => 2, 'name' => 'Exercises']);
seed_file($folder->cmid, 'mod_folder', 'content', 'ex1.txt', "$fx/ex1.txt");
seed_file($folder->cmid, 'mod_folder', 'content', 'תרגיל 2.txt', "$fx/ex1.txt");

$assign = ['course' => $course->id, 'assignsubmission_onlinetext_enabled' => 1, 'assignsubmission_file_enabled' => 1,
    'assignsubmission_file_maxfiles' => 5, 'assignsubmission_file_maxsizebytes' => 1000000, 'assignfeedback_comments_enabled' => 1,
    'duedate' => time() + 3 * DAYSECS, 'grade' => 100];
$g->create_module('assign', $assign + ['name' => 'Homework 1', 'intro' => '<p>Solve questions 1-3.</p>', 'submissiondrafts' => 0]);
$g->create_module('assign', $assign + ['name' => 'Homework 2 (draft)', 'intro' => 'Draft flow', 'submissiondrafts' => 1]);

$forum = $g->create_module('forum', ['course' => $course->id, 'type' => 'general', 'name' => 'Questions forum']);
$g->get_plugin_generator('mod_forum')->create_discussion(['course' => $course->id, 'forum' => $forum->id,
    'userid' => $teacher->id, 'name' => 'Exam scope', 'message' => '<p>Chapters 1 to 4.</p>']);

$qg = $g->get_plugin_generator('core_question');
foreach (['Practice quiz' => 0, 'Graded quiz' => 1] as $name => $max) {
    $quiz = $g->create_module('quiz', ['course' => $course->id, 'name' => $name, 'grade' => $max ? 100 : 0, 'sumgrades' => 0,
        'attempts' => $max, 'questionsperpage' => 3, 'timeclose' => time() + 5 * DAYSECS]);
    $cat = $qg->create_question_category(['contextid' => context_module::instance($quiz->cmid)->id]);
    foreach (['truefalse', 'multichoice', 'shortanswer', 'numerical', 'match', 'essay'] as $i => $type) {
        $which = $type === 'multichoice' ? 'one_of_four' : null;
        $q = $qg->create_question($type, $which, ['category' => $cat->id]);
        quiz_add_quiz_question($q->id, $quiz, intdiv($i, 3) + 1);
    }
    if (class_exists('\mod_quiz\quiz_settings')) {
        \mod_quiz\quiz_settings::create($quiz->id)->get_grade_calculator()->recompute_quiz_sumgrades();
    }
}
purge_all_caches();

$service = $DB->get_record('external_services', ['shortname' => 'moodle_mobile_app'], '*', MUST_EXIST);
$out = ['wwwroot' => $CFG->wwwroot, 'course' => (int)$course->id];
foreach (['student' => $student, 'student2' => $other, 'teacher' => $teacher] as $k => $u) {
    $out['tokens'][$k] = \core_external\util::generate_token(EXTERNAL_TOKEN_PERMANENT, $service, $u->id, context_system::instance());
}
echo json_encode($out, JSON_PRETTY_PRINT), "\n";
