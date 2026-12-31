<?php
namespace App\Services;

use App\Contracts\HasName;
use App\Models\Address as Unused;
use App\Models\Users;

class UserService
{
    public function run(): string
    {
        $user = new Users('ann');
        $user->rename('bob', true);
        $city = $user->address()->format();
        $made = Users::make();
        $total = helper_fn(3, 'items');
        return $user->getName() . $city;
    }
}