<?php
namespace App\Contracts;

interface HasName
{
    /** The display name. */
    public function getName(): string;
}