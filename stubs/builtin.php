<?php
// Built-in PHP symbols for completion, hover and signature help. Not a complete list.

// ---- Strings ----
/** Returns the length of a string in bytes. */
function strlen(string $string): int {}
/** Returns the length of a string in characters. */
function mb_strlen(string $string, ?string $encoding = null): int {}
/** Replaces all occurrences of the search string with the replacement string. */
function str_replace(array|string $search, array|string $replace, string|array $subject, &$count = null): string|array {}
/** Case-insensitive version of str_replace(). */
function str_ireplace(array|string $search, array|string $replace, string|array $subject, &$count = null): string|array {}
/** Checks if a string contains a given substring. */
function str_contains(string $haystack, string $needle): bool {}
/** Checks if a string starts with a given substring. */
function str_starts_with(string $haystack, string $needle): bool {}
/** Checks if a string ends with a given substring. */
function str_ends_with(string $haystack, string $needle): bool {}
/** Finds the position of the first occurrence of a substring. */
function strpos(string $haystack, string $needle, int $offset = 0): int|false {}
/** Finds the position of the first occurrence of a case-insensitive substring. */
function stripos(string $haystack, string $needle, int $offset = 0): int|false {}
/** Finds the position of the last occurrence of a substring. */
function strrpos(string $haystack, string $needle, int $offset = 0): int|false {}
/** Returns part of a string. */
function substr(string $string, int $offset, ?int $length = null): string {}
/** Returns part of a string, counting characters. */
function mb_substr(string $string, int $start, ?int $length = null, ?string $encoding = null): string {}
/** Counts the number of substring occurrences. */
function substr_count(string $haystack, string $needle, int $offset = 0, ?int $length = null): int {}
/** Makes a string lowercase. */
function strtolower(string $string): string {}
/** Makes a string uppercase. */
function strtoupper(string $string): string {}
/** Makes a string's first character uppercase. */
function ucfirst(string $string): string {}
/** Makes a string's first character lowercase. */
function lcfirst(string $string): string {}
/** Uppercases the first character of each word. */
function ucwords(string $string, string $separators = " \t\r\n\f\v"): string {}
/** Strips whitespace (or other characters) from the beginning and end of a string. */
function trim(string $string, string $characters = " \n\r\t\v\x00"): string {}
/** Strips whitespace (or other characters) from the beginning of a string. */
function ltrim(string $string, string $characters = " \n\r\t\v\x00"): string {}
/** Strips whitespace (or other characters) from the end of a string. */
function rtrim(string $string, string $characters = " \n\r\t\v\x00"): string {}
/** Splits a string by a separator. */
function explode(string $separator, string $string, int $limit = PHP_INT_MAX): array {}
/** Joins array elements with a string. */
function implode(array|string $separator, ?array $array = null): string {}
/** Returns a formatted string. */
function sprintf(string $format, mixed ...$values): string {}
/** Outputs a formatted string. */
function printf(string $format, mixed ...$values): int {}
/** Converts a string to an array. */
function str_split(string $string, int $length = 1): array {}
/** Pads a string to a certain length with another string. */
function str_pad(string $string, int $length, string $pad_string = " ", int $pad_type = STR_PAD_RIGHT): string {}
/** Repeats a string. */
function str_repeat(string $string, int $times): string {}
/** Converts special characters to HTML entities. */
function htmlspecialchars(string $string, int $flags = ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML401, ?string $encoding = null, bool $double_encode = true): string {}
/** Strips HTML and PHP tags from a string. */
function strip_tags(string $string, array|string|null $allowed_tags = null): string {}
/** Inserts HTML line breaks before all newlines in a string. */
function nl2br(string $string, bool $use_xhtml = true): string {}
/** Formats a number with grouped thousands. */
function number_format(float $num, int $decimals = 0, ?string $decimal_separator = ".", ?string $thousands_separator = ","): string {}
/** Binary-safe string comparison. */
function strcmp(string $string1, string $string2): int {}
/** Quotes a string for use in a regular expression. */
function preg_quote(string $str, ?string $delimiter = null): string {}
/** Performs a regular expression match. */
function preg_match(string $pattern, string $subject, &$matches = null, int $flags = 0, int $offset = 0): int|false {}
/** Performs a global regular expression match. */
function preg_match_all(string $pattern, string $subject, &$matches = null, int $flags = 0, int $offset = 0): int|false {}
/** Performs a regular expression search and replace. */
function preg_replace(string|array $pattern, string|array $replacement, string|array $subject, int $limit = -1, &$count = null): string|array|null {}
/** Performs a regular expression search and replace using a callback. */
function preg_replace_callback(string|array $pattern, callable $callback, string|array $subject, int $limit = -1, &$count = null, int $flags = 0): string|array|null {}
/** Splits a string by a regular expression. */
function preg_split(string $pattern, string $subject, int $limit = -1, int $flags = 0): array|false {}
/** Calculates the md5 hash of a string. */
function md5(string $string, bool $binary = false): string {}
/** Calculates the sha1 hash of a string. */
function sha1(string $string, bool $binary = false): string {}
/** Generates a hash value. */
function hash(string $algo, string $data, bool $binary = false, array $options = []): string {}
/** Creates a password hash. */
function password_hash(string $password, string|int|null $algo, array $options = []): string {}
/** Verifies that a password matches a hash. */
function password_verify(string $password, string $hash): bool {}
/** Encodes data with MIME base64. */
function base64_encode(string $string): string {}
/** Decodes data encoded with MIME base64. */
function base64_decode(string $string, bool $strict = false): string|false {}
/** URL-encodes a string. */
function urlencode(string $string): string {}
/** Decodes a URL-encoded string. */
function urldecode(string $string): string {}
/** Generates a URL-encoded query string. */
function http_build_query(array|object $data, string $numeric_prefix = "", ?string $arg_separator = null, int $encoding_type = PHP_QUERY_RFC1738): string {}
/** Parses a URL and returns its components. */
function parse_url(string $url, int $component = -1): int|string|array|null|false {}

// ---- Arrays ----
/** Counts all elements in an array or Countable object. */
function count(Countable|array $value, int $mode = COUNT_NORMAL): int {}
/** Checks if a value exists in an array. */
function in_array(mixed $needle, array $haystack, bool $strict = false): bool {}
/** Checks if the given key or index exists in the array. */
function array_key_exists($key, array $array): bool {}
/** Searches the array for a given value and returns the first corresponding key. */
function array_search(mixed $needle, array $haystack, bool $strict = false): int|string|false {}
/** Applies the callback to the elements of the given arrays. */
function array_map(?callable $callback, array $array, array ...$arrays): array {}
/** Filters elements of an array using a callback function. */
function array_filter(array $array, ?callable $callback = null, int $mode = 0): array {}
/** Iteratively reduces the array to a single value using a callback function. */
function array_reduce(array $array, callable $callback, mixed $initial = null): mixed {}
/** Merges one or more arrays. */
function array_merge(array ...$arrays): array {}
/** Returns all the keys of an array. */
function array_keys(array $array, mixed $filter_value = null, bool $strict = false): array {}
/** Returns all the values of an array. */
function array_values(array $array): array {}
/** Returns the values from a single column of the input array. */
function array_column(array $array, int|string|null $column_key, int|string|null $index_key = null): array {}
/** Creates an array by using one array for keys and another for its values. */
function array_combine(array $keys, array $values): array {}
/** Exchanges all keys with their associated values. */
function array_flip(array $array): array {}
/** Removes duplicate values from an array. */
function array_unique(array $array, int $flags = SORT_STRING): array {}
/** Returns an array with elements in reverse order. */
function array_reverse(array $array, bool $preserve_keys = false): array {}
/** Extracts a slice of the array. */
function array_slice(array $array, int $offset, ?int $length = null, bool $preserve_keys = false): array {}
/** Removes a portion of the array and replaces it with something else. */
function array_splice(array &$array, int $offset, ?int $length = null, mixed $replacement = []): array {}
/** Pushes one or more elements onto the end of an array. */
function array_push(array &$array, mixed ...$values): int {}
/** Pops the element off the end of an array. */
function array_pop(array &$array): mixed {}
/** Shifts an element off the beginning of an array. */
function array_shift(array &$array): mixed {}
/** Prepends one or more elements to the beginning of an array. */
function array_unshift(array &$array, mixed ...$values): int {}
/** Computes the difference of arrays. */
function array_diff(array $array, array ...$arrays): array {}
/** Computes the intersection of arrays. */
function array_intersect(array $array, array ...$arrays): array {}
/** Gets the first key of an array. */
function array_key_first(array $array): int|string|null {}
/** Gets the last key of an array. */
function array_key_last(array $array): int|string|null {}
/** Splits an array into chunks. */
function array_chunk(array $array, int $length, bool $preserve_keys = false): array {}
/** Fills an array with values. */
function array_fill(int $start_index, int $count, mixed $value): array {}
/** Calculates the sum of values in an array. */
function array_sum(array $array): int|float {}
/** Checks whether a given array is a list. */
function array_is_list(array $array): bool {}
/** Applies a user function to every member of an array. */
function array_walk(array|object &$array, callable $callback, mixed $arg = null): bool {}
/** Sorts an array in ascending order. */
function sort(array &$array, int $flags = SORT_REGULAR): bool {}
/** Sorts an array in descending order. */
function rsort(array &$array, int $flags = SORT_REGULAR): bool {}
/** Sorts an array by values using a user-defined comparison function. */
function usort(array &$array, callable $callback): bool {}
/** Sorts an array by key in ascending order. */
function ksort(array &$array, int $flags = SORT_REGULAR): bool {}
/** Sorts an array in ascending order and maintains index association. */
function asort(array &$array, int $flags = SORT_REGULAR): bool {}
/** Creates an array containing a range of elements. */
function range($start, $end, int|float $step = 1): array {}
/** Creates an array containing variables and their values. */
function compact($var_name, ...$var_names): array {}
/** Imports variables into the current symbol table from an array. */
function extract(array &$array, int $flags = EXTR_OVERWRITE, string $prefix = ""): int {}
/** Returns the highest value. */
function max(mixed $value, mixed ...$values): mixed {}
/** Returns the lowest value. */
function min(mixed $value, mixed ...$values): mixed {}

// ---- Math ----
/** Absolute value. */
function abs(int|float $num): int|float {}
/** Rounds a float. */
function round(int|float $num, int $precision = 0, int $mode = PHP_ROUND_HALF_UP): float {}
/** Rounds fractions down. */
function floor(int|float $num): float {}
/** Rounds fractions up. */
function ceil(int|float $num): float {}
/** Generates a cryptographically secure random integer. */
function random_int(int $min, int $max): int {}
/** Generates a random integer. */
function rand(int $min = 0, int $max = PHP_INT_MAX): int {}
/** Integer division. */
function intdiv(int $num1, int $num2): int {}
/** Exponential expression. */
function pow(mixed $num, mixed $exponent): int|float|object {}
/** Square root. */
function sqrt(float $num): float {}

// ---- Types and variables ----
/** Finds whether a variable is an array. */
function is_array(mixed $value): bool {}
/** Finds whether a variable is a string. */
function is_string(mixed $value): bool {}
/** Finds whether a variable is an integer. */
function is_int(mixed $value): bool {}
/** Finds whether a variable is a float. */
function is_float(mixed $value): bool {}
/** Finds whether a variable is a boolean. */
function is_bool(mixed $value): bool {}
/** Finds whether a variable is null. */
function is_null(mixed $value): bool {}
/** Finds whether a variable is a number or a numeric string. */
function is_numeric(mixed $value): bool {}
/** Finds whether a variable is an object. */
function is_object(mixed $value): bool {}
/** Verifies that a value can be called as a function. */
function is_callable(mixed $value, bool $syntax_only = false, &$callable_name = null): bool {}
/** Gets the integer value of a variable. */
function intval(mixed $value, int $base = 10): int {}
/** Gets the float value of a variable. */
function floatval(mixed $value): float {}
/** Gets the string value of a variable. */
function strval(mixed $value): string {}
/** Gets the boolean value of a variable. */
function boolval(mixed $value): bool {}
/** Gets the type of a variable. */
function gettype(mixed $value): string {}
/** Gets the type name of a variable in a way that is suitable for debugging. */
function get_debug_type(mixed $value): string {}
/** Returns the name of the class of an object. */
function get_class(object $object = null): string {}
/** Checks if the class has been defined. */
function class_exists(string $class, bool $autoload = true): bool {}
/** Checks if the class method exists. */
function method_exists($object_or_class, string $method): bool {}
/** Checks if the object or class has a property. */
function property_exists($object_or_class, string $property): bool {}
/** Return the function name is defined. */
function function_exists(string $function): bool {}
/** Dumps information about a variable. */
function var_dump(mixed $value, mixed ...$values): void {}
/** Outputs or returns a parsable string representation of a variable. */
function var_export(mixed $value, bool $return = false): ?string {}
/** Prints human-readable information about a variable. */
function print_r(mixed $value, bool $return = false): string|bool {}
/** Generates a storable representation of a value. */
function serialize(mixed $value): string {}
/** Creates a PHP value from a stored representation. */
function unserialize(string $data, array $options = []): mixed {}
/** Returns the JSON representation of a value. */
function json_encode(mixed $value, int $flags = 0, int $depth = 512): string|false {}
/** Decodes a JSON string. */
function json_decode(string $json, ?bool $associative = null, int $depth = 512, int $flags = 0): mixed {}
/** Filters a variable with a specified filter. */
function filter_var(mixed $value, int $filter = FILTER_DEFAULT, array|int $options = 0): mixed {}

// ---- Functions, errors and runtime ----
/** Calls a callback with an array of parameters. */
function call_user_func_array(callable $callback, array $args): mixed {}
/** Calls the callback given by the first parameter. */
function call_user_func(callable $callback, mixed ...$args): mixed {}
/** Returns an array comprising a function's argument list. */
function func_get_args(): array {}
/** Defines a named constant. */
function define(string $constant_name, mixed $value, bool $case_insensitive = false): bool {}
/** Checks whether a given named constant exists. */
function defined(string $constant_name): bool {}
/** Generates a user-level error/warning/notice message. */
function trigger_error(string $message, int $error_level = E_USER_NOTICE): bool {}
/** Sets a user-defined error handler function. */
function set_error_handler(?callable $callback, int $error_levels = E_ALL): ?callable {}
/** Sets a user-defined exception handler function. */
function set_exception_handler(?callable $callback): ?callable {}
/** Registers the given function as an __autoload() implementation. */
function spl_autoload_register(?callable $callback = null, bool $throw = true, bool $prepend = false): bool {}
/** Gets the value of an environment variable. */
function getenv(?string $name = null, bool $local_only = false): array|string|false {}
/** Sends a raw HTTP header. */
function header(string $header, bool $replace = true, int $response_code = 0): void {}
/** Gets or sets the HTTP response code. */
function http_response_code(int $response_code = 0): int|bool {}
/** Starts a new or resumes an existing session. */
function session_start(array $options = []): bool {}
/** Sends a cookie. */
function setcookie(string $name, string $value = "", array|int $expires_or_options = 0, string $path = "", string $domain = "", bool $secure = false, bool $httponly = false): bool {}
/** Turns on output buffering. */
function ob_start($callback = null, int $chunk_size = 0, int $flags = PHP_OUTPUT_HANDLER_STDFLAGS): bool {}
/** Gets the current buffer contents and deletes the current output buffer. */
function ob_get_clean(): string|false {}
/** Delays the program execution for the given number of seconds. */
function sleep(int $seconds): int {}

// ---- Date and time ----
/** Formats a Unix timestamp. */
function date(string $format, ?int $timestamp = null): string {}
/** Returns the current Unix timestamp. */
function time(): int {}
/** Returns the current Unix timestamp with microseconds. */
function microtime(bool $as_float = false): string|float {}
/** Parses an English textual datetime description into a Unix timestamp. */
function strtotime(string $datetime, ?int $baseTimestamp = null): int|false {}
/** Gets the Unix timestamp for a date. */
function mktime(int $hour, ?int $minute = null, ?int $second = null, ?int $month = null, ?int $day = null, ?int $year = null): int|false {}

// ---- Files ----
/** Reads an entire file into a string. */
function file_get_contents(string $filename, bool $use_include_path = false, $context = null, int $offset = 0, ?int $length = null): string|false {}
/** Writes data to a file. */
function file_put_contents(string $filename, mixed $data, int $flags = 0, $context = null): int|false {}
/** Checks whether a file or directory exists. */
function file_exists(string $filename): bool {}
/** Tells whether the filename is a regular file. */
function is_file(string $filename): bool {}
/** Tells whether the filename is a directory. */
function is_dir(string $filename): bool {}
/** Makes a directory. */
function mkdir(string $directory, int $permissions = 0777, bool $recursive = false, $context = null): bool {}
/** Deletes a file. */
function unlink(string $filename, $context = null): bool {}
/** Opens a file or URL. */
function fopen(string $filename, string $mode, bool $use_include_path = false, $context = null) {}
/** Closes an open file pointer. */
function fclose($stream): bool {}
/** Binary-safe file write. */
function fwrite($stream, string $data, ?int $length = null): int|false {}
/** Gets a line from a file pointer. */
function fgets($stream, ?int $length = null): string|false {}
/** Reads an entire file into an array. */
function file(string $filename, int $flags = 0, $context = null): array|false {}
/** Returns the trailing name component of a path. */
function basename(string $path, string $suffix = ""): string {}
/** Returns a parent directory's path. */
function dirname(string $path, int $levels = 1): string {}
/** Returns canonicalized absolute pathname. */
function realpath(string $path): string|false {}
/** Finds pathnames matching a pattern. */
function glob(string $pattern, int $flags = 0): array|false {}
/** Lists files and directories inside the specified path. */
function scandir(string $directory, int $sorting_order = SCANDIR_SORT_ASCENDING, $context = null): array|false {}

// ---- Constants ----
const PHP_EOL = "\n";
const PHP_INT_MAX = 9223372036854775807;
const PHP_INT_MIN = -9223372036854775808;
const PHP_VERSION = "8.3.0";
const PHP_OS = "Linux";
const E_ALL = 32767;
const E_ERROR = 1;
const E_WARNING = 2;
const E_NOTICE = 8;
const E_USER_ERROR = 256;
const E_USER_WARNING = 512;
const E_USER_NOTICE = 1024;
const JSON_PRETTY_PRINT = 128;
const JSON_UNESCAPED_SLASHES = 64;
const JSON_UNESCAPED_UNICODE = 256;
const JSON_THROW_ON_ERROR = 4194304;
const SORT_REGULAR = 0;
const SORT_STRING = 2;
const COUNT_NORMAL = 0;
const ENT_QUOTES = 3;
const FILTER_DEFAULT = 516;
const FILTER_VALIDATE_EMAIL = 274;
const FILTER_VALIDATE_INT = 257;
const DIRECTORY_SEPARATOR = "/";

// ---- Interfaces ----
interface Traversable {}
interface Iterator extends Traversable {
    public function current(): mixed;
    public function next(): void;
    public function key(): mixed;
    public function valid(): bool;
    public function rewind(): void;
}
interface IteratorAggregate extends Traversable {
    public function getIterator(): Iterator;
}
interface ArrayAccess {
    public function offsetExists(mixed $offset): bool;
    public function offsetGet(mixed $offset): mixed;
    public function offsetSet(mixed $offset, mixed $value): void;
    public function offsetUnset(mixed $offset): void;
}
interface Countable {
    public function count(): int;
}
interface JsonSerializable {
    public function jsonSerialize(): mixed;
}
interface Stringable {
    public function __toString(): string;
}
interface Throwable extends Stringable {
    public function getMessage(): string;
    public function getCode();
    public function getFile(): string;
    public function getLine(): int;
    public function getTrace(): array;
    public function getTraceAsString(): string;
    public function getPrevious(): ?Throwable;
}
interface DateTimeInterface {
    const ATOM = "Y-m-d\TH:i:sP";
    public function format(string $format): string;
    public function getTimestamp(): int;
    public function getTimezone(): DateTimeZone|false;
    public function diff(DateTimeInterface $targetObject, bool $absolute = false): DateInterval;
}

// ---- Classes ----
class stdClass {}
/** Base class for all user exceptions. */
class Exception implements Throwable {
    protected $message = '';
    protected $code = 0;
    protected string $file = '';
    protected int $line = 0;
    public function __construct(string $message = "", int $code = 0, ?Throwable $previous = null) {}
    final public function getMessage(): string {}
    final public function getCode() {}
    final public function getFile(): string {}
    final public function getLine(): int {}
    final public function getTrace(): array {}
    final public function getTraceAsString(): string {}
    final public function getPrevious(): ?Throwable {}
    public function __toString(): string {}
}
class Error implements Throwable {
    public function __construct(string $message = "", int $code = 0, ?Throwable $previous = null) {}
    final public function getMessage(): string {}
    final public function getCode() {}
    final public function getFile(): string {}
    final public function getLine(): int {}
    final public function getTrace(): array {}
    final public function getTraceAsString(): string {}
    final public function getPrevious(): ?Throwable {}
    public function __toString(): string {}
}
class TypeError extends Error {}
class ValueError extends Error {}
class ErrorException extends Exception {}
class LogicException extends Exception {}
class InvalidArgumentException extends LogicException {}
class DomainException extends LogicException {}
class LengthException extends LogicException {}
class BadFunctionCallException extends LogicException {}
class BadMethodCallException extends BadFunctionCallException {}
class RuntimeException extends Exception {}
class OutOfBoundsException extends RuntimeException {}
class OverflowException extends RuntimeException {}
class UnexpectedValueException extends RuntimeException {}
class JsonException extends Exception {}

final class Closure {
    public static function fromCallable(callable $callback): Closure {}
    public function bindTo(?object $newThis, object|string|null $newScope = "static"): ?Closure {}
    public function call(object $newThis, mixed ...$args): mixed {}
}
class ArrayObject implements IteratorAggregate, ArrayAccess, Countable {
    public function __construct(object|array $array = [], int $flags = 0, string $iteratorClass = "ArrayIterator") {}
    public function getArrayCopy(): array {}
    public function count(): int {}
    public function getIterator(): Iterator {}
    public function offsetExists(mixed $key): bool {}
    public function offsetGet(mixed $key): mixed {}
    public function offsetSet(mixed $key, mixed $value): void {}
    public function offsetUnset(mixed $key): void {}
}
class ArrayIterator implements Iterator, ArrayAccess, Countable {
    public function __construct(object|array $array = [], int $flags = 0) {}
    public function current(): mixed {}
    public function next(): void {}
    public function key(): mixed {}
    public function valid(): bool {}
    public function rewind(): void {}
    public function count(): int {}
    public function offsetExists(mixed $key): bool {}
    public function offsetGet(mixed $key): mixed {}
    public function offsetSet(mixed $key, mixed $value): void {}
    public function offsetUnset(mixed $key): void {}
}
class DateTimeZone {
    public function __construct(string $timezone) {}
    public function getName(): string {}
}
class DateInterval {
    public int $y;
    public int $m;
    public int $d;
    public int $h;
    public int $i;
    public int $s;
    public mixed $days;
    public function __construct(string $duration) {}
    public function format(string $format): string {}
}
class DateTime implements DateTimeInterface {
    public function __construct(string $datetime = "now", ?DateTimeZone $timezone = null) {}
    public static function createFromFormat(string $format, string $datetime, ?DateTimeZone $timezone = null): DateTime|false {}
    public function format(string $format): string {}
    public function modify(string $modifier): DateTime|false {}
    public function setDate(int $year, int $month, int $day): DateTime {}
    public function setTime(int $hour, int $minute, int $second = 0, int $microsecond = 0): DateTime {}
    public function setTimezone(DateTimeZone $timezone): DateTime {}
    public function getTimestamp(): int {}
    public function getTimezone(): DateTimeZone|false {}
    public function add(DateInterval $interval): DateTime {}
    public function sub(DateInterval $interval): DateTime {}
    public function diff(DateTimeInterface $targetObject, bool $absolute = false): DateInterval {}
}
class DateTimeImmutable implements DateTimeInterface {
    public function __construct(string $datetime = "now", ?DateTimeZone $timezone = null) {}
    public static function createFromFormat(string $format, string $datetime, ?DateTimeZone $timezone = null): DateTimeImmutable|false {}
    public function format(string $format): string {}
    public function modify(string $modifier): DateTimeImmutable|false {}
    public function setTimezone(DateTimeZone $timezone): DateTimeImmutable {}
    public function getTimestamp(): int {}
    public function getTimezone(): DateTimeZone|false {}
    public function add(DateInterval $interval): DateTimeImmutable {}
    public function sub(DateInterval $interval): DateTimeImmutable {}
    public function diff(DateTimeInterface $targetObject, bool $absolute = false): DateInterval {}
}
class PDO {
    const ATTR_ERRMODE = 3;
    const ERRMODE_EXCEPTION = 2;
    const FETCH_ASSOC = 2;
    const FETCH_OBJ = 5;
    const PARAM_INT = 1;
    const PARAM_STR = 2;
    public function __construct(string $dsn, ?string $username = null, ?string $password = null, ?array $options = null) {}
    public function prepare(string $query, array $options = []): PDOStatement|false {}
    public function query(string $query, ?int $fetchMode = null): PDOStatement|false {}
    public function exec(string $statement): int|false {}
    public function lastInsertId(?string $name = null): string|false {}
    public function beginTransaction(): bool {}
    public function commit(): bool {}
    public function rollBack(): bool {}
    public function setAttribute(int $attribute, mixed $value): bool {}
}
class PDOStatement implements IteratorAggregate {
    public function execute(?array $params = null): bool {}
    public function fetch(int $mode = PDO::FETCH_DEFAULT, int $cursorOrientation = PDO::FETCH_ORI_NEXT, int $cursorOffset = 0): mixed {}
    public function fetchAll(int $mode = PDO::FETCH_DEFAULT, mixed ...$args): array {}
    public function fetchColumn(int $column = 0): mixed {}
    public function bindValue(int|string $param, mixed $value, int $type = PDO::PARAM_STR): bool {}
    public function bindParam(int|string $param, mixed &$var, int $type = PDO::PARAM_STR, int $maxLength = 0, mixed $driverOptions = null): bool {}
    public function rowCount(): int {}
    public function getIterator(): Iterator {}
}
