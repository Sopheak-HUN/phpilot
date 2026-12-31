<?php
namespace App\Models;

abstract class Base
{
    protected int $id = 0;

    public function getId(): int
    {
        return $this->id;
    }

    public static function make(): static
    {
        return new static();
    }
}